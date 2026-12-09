package com.mceryilmaz.whitedesk

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.graphics.drawable.IconCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import expo.modules.inwhiteringtone.RingtonePlayer
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class WhiteDeskMessagingService : FirebaseMessagingService() {

    companion object {
        private const val TAG = "WhiteDeskFCM"
        const val CALL_CHANNEL_ID = "whitedesk_calls_v5"
        const val PTT_CHANNEL_ID = "whitedesk_ptt_v5"
        const val RD_CHANNEL_ID = "whitedesk_rd_v5"
        const val MESSAGE_CHANNEL_ID = "whitedesk_messages_v2"
        const val CALL_NOTIFICATION_ID = 77777
        const val PTT_NOTIFICATION_ID = 88888
        const val RD_NOTIFICATION_ID = 99999
        const val MESSAGE_NOTIFICATION_BASE_ID = 55000
        const val PREFS_NAME = "WhiteDeskPushPrefs"
        const val KEY_FCM_TOKEN = "latest_fcm_token"

        fun getSavedToken(context: Context): String? {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getString(KEY_FCM_TOKEN, null)
        }

        fun saveToken(context: Context, token: String) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_FCM_TOKEN, token).apply()
        }
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i(TAG, "New FCM Token received (len=${token.length})")
        saveToken(applicationContext, token)
        WhiteDeskNotificationModule.getSavedWhiteId(applicationContext)?.let { savedId ->
            if (savedId.isNotEmpty()) {
                WhiteDeskNotificationModule.syncFcmTopic(savedId, null)
            }
        }
        WhiteDeskNotificationModule.sendTokenEvent(token)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.i(TAG, "FCM Message received from: ${remoteMessage.from}")

        val data = remoteMessage.data
        val notification = remoteMessage.notification

        val rawType = (data["type"] ?: "").trim()
        val isHelpDeskMsg = rawType == "helpdesk_message" ||
            data["isHelpDesk"] == "true" ||
            (rawType.isEmpty() && data["callType"] == null && (notification != null || data["title"] != null || data["body"] != null))
        val type = if (isHelpDeskMsg) "helpdesk_message" else (if (rawType.isNotEmpty()) rawType else "incoming_call")
        val ticketId = data["ticketId"] ?: ""
        val callerAlias = data["callerAlias"] ?: data["callerName"] ?: getString(R.string.wd_default_caller_admin)
        val callerWhiteId = (data["callerWhiteId"] ?: "").trim().lowercase()
        val callType = data["callType"] ?: (if (type == "direct_ptt") "ptt" else "call")

        // 0. DESTEK BİLETİ / MESAJI BİLDİRİMİ (Kesinlikle gelen arama çalmaz; Android Native varsayılan bildirim sesi çalar ve D1 senkronize edilir)
        if (type == "helpdesk_message") {
            val myWhiteId = WhiteDeskNotificationModule.getSavedWhiteId(applicationContext)
            if (!myWhiteId.isNullOrEmpty() && callerWhiteId.isNotEmpty() && callerWhiteId.equals(myWhiteId, ignoreCase = true)) {
                Log.i(TAG, "Self message push dropped.")
                return
            }
            val msgTitle = notification?.title ?: data["title"] ?: getString(R.string.wd_support_title)
            val msgBody = notification?.body ?: data["body"] ?: getString(R.string.wd_support_new_msg)
            WhiteDeskNotificationModule.sendTicketPushEvent(ticketId, msgTitle, msgBody)
            showStandardMessageNotification(msgTitle, msgBody, ticketId)
            // Uygulama arka planda veya tamamen kapalıysa (killed state) D1 + R2'yi anında çekip yerel spooled kasaya mühürle ve Burn-on-ACK ile buharlaştır
            if (!myWhiteId.isNullOrEmpty() && !isAppInForeground()) {
                spoolFromRelayInBackground(myWhiteId, ticketId)
            }
            return
        }

        // 1. ÇAĞRI İPTAL PUSH BİLDİRİMİ (Arayan vazgeçtiğinde arananın zilini ve bildirimini derhal sustur)
        if (type == "cancel_call") {
            Log.i(TAG, "Cancel call push received for ticketId: $ticketId. Dismissing notification & stopping ringtone.")
            val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            notificationManager.cancel(CALL_NOTIFICATION_ID)
            notificationManager.cancel(PTT_NOTIFICATION_ID)
            notificationManager.cancel(RD_NOTIFICATION_ID)
            try {
                RingtonePlayer.stop()
            } catch (e: Exception) {
                Log.w(TAG, "Error stopping ringtone on cancel: ${e.message}")
            }
            WhiteDeskNotificationModule.sendCallActionEvent("hangup", ticketId, callerWhiteId)
            return
        }

        // KENDİ KENDİNE BİLDİRİM KONTROLÜ: Eğer arayan kişi bu cihaz ise bildirimi doğrudan düşür
        val myWhiteId = WhiteDeskNotificationModule.getSavedWhiteId(applicationContext)
        if (!myWhiteId.isNullOrEmpty() && callerWhiteId.isNotEmpty()) {
            if (callerWhiteId.equals(myWhiteId, ignoreCase = true)) {
                Log.i(TAG, "Self push dropped: callerWhiteId matches own device identity.")
                return
            }
        }

        val isRemoteDesktop = type == "remote_desktop_offer" || callType == "remote_desktop"
        val isOrgPtt = !isRemoteDesktop && type == "org_ptt"
        val isDirectPtt = !isRemoteDesktop && !isOrgPtt && (type == "direct_ptt" || callType == "ptt")

        // 0.5. GELİŞMİŞ ÖZELLİK VE KULLANICI İZİN KİLİDİ (Arka planda kapalı özellik için asla zil/bildirim çalmaz)
        val requiredPermKey = when {
            isRemoteDesktop -> WhiteDeskNotificationModule.KEY_ALLOW_RD
            isOrgPtt -> WhiteDeskNotificationModule.KEY_ALLOW_RADIO
            isDirectPtt -> WhiteDeskNotificationModule.KEY_ALLOW_PTT
            else -> WhiteDeskNotificationModule.KEY_ALLOW_VOICE
        }
        if (!WhiteDeskNotificationModule.isFeatureAllowed(applicationContext, requiredPermKey)) {
            Log.i(TAG, "Push dropped at native level: feature disabled ($requiredPermKey)")
            if (!isOrgPtt && ticketId.isNotEmpty()) {
                sendDisabledFeatureRejectInBackground(ticketId, isRemoteDesktop, isDirectPtt)
            }
            return
        }

        // 1. KESİN VE KIRILAMAZ FİRMA (TENANT) İZOLASYONU (ZERO TRUST)
        // Eğer push bildirimi belirli bir şirkete aitse ve bu cihaz o şirkete ait değilse DERHAL DÜŞÜR!
        val targetTenantId = (data["tenantId"] ?: "").trim().lowercase()
        val myTenantId = WhiteDeskNotificationModule.getSavedTenantId(applicationContext)?.trim()?.lowercase() ?: ""
        val isTenantEquivalent = { t1: String, t2: String ->
            val c1 = t1.trim().lowercase()
            val c2 = t2.trim().lowercase()
            if (c1.isEmpty() || c2.isEmpty()) true
            else if (c1 == c2) true
            else {
                val isP1 = c1 == "default" || c1.startsWith("ent_1fc4c76b722c")
                val isP2 = c2 == "default" || c2.startsWith("ent_1fc4c76b722c")
                isP1 && isP2
            }
        }

        if (targetTenantId.isNotEmpty() && myTenantId.isNotEmpty() && !isTenantEquivalent(targetTenantId, myTenantId)) {
            Log.w(TAG, "Cross-tenant call push dropped at native level! TargetTenant: $targetTenantId, MyTenant: $myTenantId")
            return
        }

        // 2. KESİN VE KIRILAMAZ GRUP / BİRİM (ORG) İZOLASYONU (ZERO TRUST)
        // Telsiz anonsunu başlatan admin bir gruba bağlıysa ya da bir grup seçmişse;
        // aynı şekilde Global Admin de bir grup seçerek anons başlatmışsa, KESİNLİKLE sadece o gruba
        // mensup kişilerde çalar. Bu grup dışındaki kullanıcılarda davet zili ve bildirim ASLA ÇALMAZ!
        val targetOrgId = (data["orgId"] ?: "").trim().lowercase()
        val isSpecificOrg = targetOrgId.isNotEmpty() && targetOrgId != "all" && targetOrgId != "*" && targetOrgId != "global"
        if (isOrgPtt && isSpecificOrg) {
            val myOrgId = WhiteDeskNotificationModule.getSavedOrgId(applicationContext)?.trim()?.lowercase() ?: ""
            if (myOrgId.isNotEmpty() && myOrgId != "all" && myOrgId != "*" && myOrgId != "global" && myOrgId != targetOrgId) {
                Log.w(TAG, "Cross-group PTT broadcast push dropped at native level! TargetOrg: $targetOrgId, MyOrg: $myOrgId")
                return
            }
        }

        val title = when {
            isRemoteDesktop -> getString(R.string.wd_rd_request_title)
            isOrgPtt -> getString(R.string.wd_ptt_broadcast_title)
            isDirectPtt -> getString(R.string.wd_ptt_call_title)
            type == "incoming_call" -> getString(R.string.wd_voice_call_title)
            else -> notification?.title ?: data["title"] ?: getString(R.string.wd_support_call_title)
        }

        val body = when {
            isRemoteDesktop -> {
                val caller = if (callerAlias.isNotBlank()) callerAlias else getString(R.string.wd_default_caller_admin)
                getString(R.string.wd_rd_request_body, caller)
            }
            isOrgPtt -> {
                val caller = if (callerAlias.isNotBlank()) callerAlias else getString(R.string.wd_default_caller_admin)
                getString(R.string.wd_ptt_broadcast_body, caller)
            }
            isDirectPtt -> {
                val caller = if (callerAlias.isNotBlank()) callerAlias else getString(R.string.wd_default_caller_admin)
                getString(R.string.wd_ptt_call_body, caller)
            }
            type == "incoming_call" -> {
                val caller = if (callerAlias.isNotBlank()) callerAlias else getString(R.string.wd_default_caller_admin)
                getString(R.string.wd_voice_call_body, caller)
            }
            else -> notification?.body ?: data["body"] ?: getString(R.string.wd_call_request_fallback)
        }

        val orgId = data["orgId"] ?: ""
        val targetOrgName = data["orgName"] ?: ""

        showCallHeadsUpNotification(
            title = title,
            body = body,
            ticketId = ticketId,
            callerAlias = callerAlias,
            callerWhiteId = callerWhiteId,
            callType = callType,
            type = type,
            orgId = orgId,
            targetOrgName = targetOrgName,
            tenantId = targetTenantId
        )
    }

    private fun showCallHeadsUpNotification(
        title: String,
        body: String,
        ticketId: String,
        callerAlias: String,
        callerWhiteId: String,
        callType: String,
        type: String,
        orgId: String = "",
        targetOrgName: String = "",
        tenantId: String = ""
    ) {
        // 0. UYGULAMA ZATEN ÖN PLANDAYSA (Kullanıcı uygulamaya bakıyorsa):
        // Üst bildirim bandını hiç çıkarma, doğrudan uygulama içindeki cevaplama modalını aç!
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or 
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or 
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra("fcm_incoming_call", true)
            putExtra("call_action", "open")
            putExtra("ticketId", ticketId)
            putExtra("callerAlias", callerAlias)
            putExtra("callerWhiteId", callerWhiteId)
            putExtra("callType", callType)
            putExtra("type", type)
            putExtra("targetOrgId", orgId)
            putExtra("targetOrgName", targetOrgName)
            putExtra("tenantId", tenantId)
        }

        if (WhiteDeskNotificationModule.isAppInForeground) {
            Log.i(TAG, "App is already in foreground; presenting call modal directly without notification banner.")
            WhiteDeskNotificationModule.sendCallIntentEvent(launchIntent)
            return
        }

        val canOverlayFromBg = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && android.provider.Settings.canDrawOverlays(this))
        if (canOverlayFromBg) {
            try {
                Log.i(TAG, "Overlay permission active; launching MainActivity directly from background.")
                startActivity(launchIntent)
                WhiteDeskNotificationModule.sendCallIntentEvent(launchIntent)
                return
            } catch (e: Exception) {
                Log.w(TAG, "Direct background startActivity failed, falling back to notification: ${e.message}")
            }
        }

        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        createCallNotificationChannels(notificationManager)

        val isRemoteDesktop = type == "remote_desktop_offer" || callType == "remote_desktop"
        val isPtt = !isRemoteDesktop && (type == "org_ptt" || type == "direct_ptt" || callType == "ptt")
        val targetChannelId = when {
            isRemoteDesktop -> RD_CHANNEL_ID
            isPtt -> PTT_CHANNEL_ID
            else -> CALL_CHANNEL_ID
        }
        val targetNotificationId = when {
            isRemoteDesktop -> RD_NOTIFICATION_ID
            isPtt -> PTT_NOTIFICATION_ID
            else -> CALL_NOTIFICATION_ID
        }

        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager

        val isScreenOn = powerManager.isInteractive
        val isLocked = keyguardManager?.isKeyguardLocked ?: false

        val pendingIntent = PendingIntent.getActivity(
            this,
            targetNotificationId,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // 2. "CEVAPLA" / "KATIL" / "ONAYLA" Butonu İntenti
        val answerIntent = Intent(this, MainActivity::class.java).apply {
            action = "com.mceryilmaz.whitedesk.ACTION_ANSWER_CALL"
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or 
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or 
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra("fcm_incoming_call", true)
            putExtra("call_action", "answer")
            putExtra("ticketId", ticketId)
            putExtra("callerAlias", callerAlias)
            putExtra("callerWhiteId", callerWhiteId)
            putExtra("callType", if (isRemoteDesktop) "remote_desktop" else if (isPtt) "ptt" else "call")
            putExtra("type", type)
            putExtra("targetOrgId", orgId)
            putExtra("targetOrgName", targetOrgName)
            putExtra("tenantId", tenantId)
        }
        val answerPendingIntent = PendingIntent.getActivity(
            this,
            if (isRemoteDesktop) 99991 else if (isPtt) 88881 else 77771,
            answerIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // 3. "REDDET" / "KAPAT" Butonu İntenti (Tek bir kırmızı buton; ekstra siyah buton yok!)
        val rejectIntent = Intent(this, CallActionReceiver::class.java).apply {
            action = "com.mceryilmaz.whitedesk.ACTION_REJECT_CALL"
            putExtra("ticketId", ticketId)
            putExtra("callerWhiteId", callerWhiteId)
        }
        val rejectPendingIntent = PendingIntent.getBroadcast(
            this,
            if (isRemoteDesktop) 99992 else if (isPtt) 88882 else 77772,
            rejectIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Cihaz kilitli veya ekran kapalıysa ekranı uyandır
        if (!isScreenOn || isLocked) {
            try {
                @Suppress("DEPRECATION")
                val wakeLock = powerManager.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                    "whitedesk:incoming_call_screen_wake"
                )
                wakeLock.acquire(15000L)
            } catch (e: Exception) {
                Log.w(TAG, "WakeLock acquire failed: ${e.message}")
            }
        }

        // Uzak Masaüstü için SMS/bildirim sesi (TYPE_NOTIFICATION), telsiz için radio_incoming, sesli arama için inwhite_ringtone
        val soundUri = when {
            isRemoteDesktop -> android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            isPtt -> Uri.parse("android.resource://${packageName}/raw/radio_incoming")
            else -> Uri.parse("android.resource://${packageName}/raw/inwhite_ringtone")
        }
        val vibrationPattern = longArrayOf(0, 600, 300, 600, 300, 600)

        // Yuvarlak ikon alanı ve büyük ikon için uygulamanın masaüstü launcher ikonu
        val appIconCompat = IconCompat.createWithResource(this, R.mipmap.ic_launcher)

        val notificationBuilder = NotificationCompat.Builder(this, targetChannelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setLargeIcon(appIconCompat.toIcon(this))
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setOngoing(true) // Telsiz ve arama bildirimleri ekranda kalıcı olmalı
            .setVibrate(vibrationPattern)
            .setSound(soundUri)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pendingIntent)
            .setFullScreenIntent(pendingIntent, !isScreenOn || isLocked)

        // Person objesine de uygulama ikonunu bağla; böylece baş harf (T vb.) yerine uygulama logosu çıkar
        val callerPerson = Person.Builder()
            .setName(title)
            .setIcon(appIconCompat)
            .setImportant(true)
            .build()

        // Geniş CallStyle bandı (Yeşil Katıl/Cevapla, Tek Kırmızı Reddet - ekstra siyah buton yok!)
        val callStyle = NotificationCompat.CallStyle.forIncomingCall(
            callerPerson,
            rejectPendingIntent,
            answerPendingIntent
        )
        notificationBuilder.setStyle(callStyle)

        val builtNotification = notificationBuilder.build().apply {
            flags = flags or Notification.FLAG_INSISTENT
        }

        notificationManager.notify(targetNotificationId, builtNotification)
    }

    private fun createCallNotificationChannels(manager: NotificationManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                manager.deleteNotificationChannel("whitedesk_calls")
                manager.deleteNotificationChannel("whitedesk_calls_v2")
                manager.deleteNotificationChannel("whitedesk_calls_v3")
                manager.deleteNotificationChannel("whitedesk_calls_v4")
                manager.deleteNotificationChannel("whitedesk_ptt_v2")
                manager.deleteNotificationChannel("whitedesk_ptt_v3")
                manager.deleteNotificationChannel("whitedesk_ptt_v4")
            } catch (_: Exception) {}

            val callSoundUri = Uri.parse("android.resource://${packageName}/raw/inwhite_ringtone")
            val pttSoundUri = Uri.parse("android.resource://${packageName}/raw/radio_incoming")
            val audioAttributes = AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .build()

            // 1. Sesli Arama Kanalı (WhiteDesk Melodisi ile çalar)
            if (manager.getNotificationChannel(CALL_CHANNEL_ID) == null) {
                val callChannel = NotificationChannel(
                    CALL_CHANNEL_ID,
                    getString(R.string.wd_channel_calls_name),
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = getString(R.string.wd_channel_calls_desc)
                    enableLights(true)
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 600, 300, 600, 300, 600)
                    setSound(callSoundUri, audioAttributes)
                    lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                }
                manager.createNotificationChannel(callChannel)
            }

            // 2. Telsiz Kanalı (radio_incoming ile çalar)
            if (manager.getNotificationChannel(PTT_CHANNEL_ID) == null) {
                val pttChannel = NotificationChannel(
                    PTT_CHANNEL_ID,
                    getString(R.string.wd_channel_ptt_name),
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = getString(R.string.wd_channel_ptt_desc)
                    enableLights(true)
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 600, 300, 600, 300, 600)
                    setSound(pttSoundUri, audioAttributes)
                    lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                }
                manager.createNotificationChannel(pttChannel)
            }

            // 3. Uzak Masaüstü Kanalı (SMS / Bildirim Sesi ile çalar - telsiz giden zili değil)
            try {
                manager.deleteNotificationChannel("whitedesk_rd_v3")
                manager.deleteNotificationChannel("whitedesk_rd_v4")
            } catch (_: Exception) {}

            val rdSoundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            if (manager.getNotificationChannel(RD_CHANNEL_ID) == null) {
                val rdChannel = NotificationChannel(
                    RD_CHANNEL_ID,
                    getString(R.string.wd_channel_rd_name),
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = getString(R.string.wd_channel_rd_desc)
                    enableLights(true)
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 300, 200, 300)
                    setSound(rdSoundUri, audioAttributes)
                    lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                }
                manager.createNotificationChannel(rdChannel)
            }

            // 4. Standart Destek Mesajı Kanalı (Android Native Varsayılan Bildirim Sesi ile çalar)
            val msgAudioAttrs = AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .build()
            if (manager.getNotificationChannel(MESSAGE_CHANNEL_ID) == null) {
                val msgChannel = NotificationChannel(
                    MESSAGE_CHANNEL_ID,
                    getString(R.string.wd_channel_tickets_name),
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = getString(R.string.wd_channel_tickets_desc)
                    enableLights(true)
                    enableVibration(true)
                    setSound(rdSoundUri, msgAudioAttrs)
                    lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                }
                manager.createNotificationChannel(msgChannel)
            }
        }
    }

    private fun showStandardMessageNotification(title: String, body: String, ticketId: String) {
        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        createCallNotificationChannels(notificationManager)

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra("ticketId", ticketId)
            putExtra("type", "helpdesk_message")
        }

        val notifId = if (ticketId.isNotEmpty()) {
            MESSAGE_NOTIFICATION_BASE_ID + (ticketId.hashCode() and 0x0FFF)
        } else {
            MESSAGE_NOTIFICATION_BASE_ID + (System.currentTimeMillis() and 0x0FFF).toInt()
        }

        val pendingIntent = PendingIntent.getActivity(
            this,
            notifId,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val defaultSoundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)

        val notification = NotificationCompat.Builder(this, MESSAGE_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setSound(defaultSoundUri)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pendingIntent)
            .build()

        notificationManager.notify(notifId, notification)
    }

    private fun isAppInForeground(): Boolean {
        if (WhiteDeskNotificationModule.isAppInForeground) return true
        return try {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
            val procs = am.runningAppProcesses ?: return false
            val pkg = applicationContext.packageName
            procs.any {
                it.processName == pkg &&
                    it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun applySignedAuthHeaders(
        conn: HttpURLConnection,
        method: String,
        pathWithQuery: String,
        bodyBytes: ByteArray = ByteArray(0)
    ): Boolean {
        val headers = VaultPackModule.signHttpRequestHeaders(applicationContext, method, pathWithQuery, bodyBytes)
            ?: return false
        for ((k, v) in headers) {
            conn.setRequestProperty(k, v)
        }
        return true
    }

    /**
     * Killed-State / Background Direct Vault Sealing:
     * Fetches targeted encrypted ticket/message from D1 + encrypted R2 attachment using P-256 signed headers,
     * seals directly into <filesDir>/vaults/desk/desk.db (WAL) + desk_pack_XXX.bin via VaultPackModule,
     * and dispatches Burn-on-ACK ONLY when native sealing confirms SEALED_AND_ACK.
     */
    private fun spoolFromRelayInBackground(myBlindId: String, ticketId: String) {
        try {
            val relayBase = "https://api.whitedesk.one"
            val encRecipient = URLEncoder.encode(myBlindId.trim(), "UTF-8").replace("+", "%20")
            val ticketQuery = if (ticketId.isNotEmpty()) "&ticket_id=${URLEncoder.encode(ticketId.trim(), "UTF-8").replace("+", "%20")}" else ""
            val inboxPath = "/api/relay/inbox?recipient_blind_id=$encRecipient$ticketQuery"
            val inboxUrl = "$relayBase$inboxPath"

            val conn = (URL(inboxUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("Accept", "application/json")
            }
            if (!applySignedAuthHeaders(conn, "GET", inboxPath)) {
                conn.disconnect()
                Log.i(TAG, "BgVaultSeal: Device identity not yet sealed — deferring to foreground.")
                return
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                conn.disconnect()
                return
            }
            val bodyStr = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()

            val root = JSONObject(bodyStr)
            val messages = root.optJSONArray("messages") ?: return
            if (messages.length() == 0) return

            for (i in 0 until messages.length()) {
                val item = messages.optJSONObject(i) ?: continue
                val msgId = item.optString("id", "").trim()
                val senderId = item.optString("sender_blind_id", "").trim()
                if (msgId.isEmpty() || senderId.equals(myBlindId, ignoreCase = true)) continue

                // If encrypted R2 attachment exists, download it completely BEFORE sealing & ACKing.
                // Multi-part (>24 MB) chunked manifests (`["..._p000.enc"]` or `{"chunks":[...]}`) defer cleanly to foreground streaming.
                val r2Key = item.optString("attachment_r2_key", "").trim()
                if (r2Key.startsWith("[") || r2Key.startsWith("{")) {
                    Log.i(TAG, "BgVaultSeal: Multi-part chunked R2 manifest for $msgId — deferring to foreground stream without ACK.")
                    continue
                }
                var r2Base64: String? = null
                if (r2Key.isNotEmpty() && r2Key != "null") {
                    val attPath = "/api/relay/attachment/${URLEncoder.encode(r2Key, "UTF-8").replace("+", "%20")}?format=base64"
                    val attUrl = "$relayBase$attPath"
                    val attConn = (URL(attUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = 10000
                        readTimeout = 15000
                        setRequestProperty("Accept", "application/json")
                    }
                    if (!applySignedAuthHeaders(attConn, "GET", attPath)) {
                        attConn.disconnect()
                        continue
                    }
                    val attCode = attConn.responseCode
                    if (attCode !in 200..299) {
                        attConn.disconnect()
                        Log.w(TAG, "BgVaultSeal: R2 fetch failed ($attCode) for $msgId — skipping ACK.")
                        continue
                    }
                    val attBody = attConn.inputStream.bufferedReader().use { it.readText() }
                    attConn.disconnect()
                    val b64 = JSONObject(attBody).optString("base64", "")
                    if (b64.isEmpty()) {
                        Log.w(TAG, "BgVaultSeal: R2 base64 empty for $msgId — skipping ACK.")
                        continue
                    }
                    r2Base64 = b64
                }

                // Seal directly into <filesDir>/vaults/desk/desk.db + desk_pack_XXX.bin (no intermediate JSON spool)
                val outcome = try {
                    VaultPackModule.sealRelayItemDirectToDeskVault(
                        applicationContext,
                        myBlindId,
                        item,
                        r2Base64
                    )
                } catch (sealErr: Exception) {
                    Log.w(TAG, "BgVaultSeal: Native vault seal failed for $msgId: ${sealErr.message}")
                    VaultPackModule.Companion.NativeSealOutcome.DEFER_TO_FOREGROUND
                }

                if (outcome != VaultPackModule.Companion.NativeSealOutcome.SEALED_AND_ACK) {
                    Log.i(TAG, "BgVaultSeal: Outcome=$outcome for msg=$msgId (leaving in relay without ACK)")
                    continue
                }

                // Burn-on-ACK: Vaporize D1 + R2 immediately after SQLite + Packfile sealing succeeds
                try {
                    val ackPayload = JSONObject().apply {
                        put("id", msgId)
                        if (r2Key.isNotEmpty() && r2Key != "null") put("r2_key", r2Key)
                        put("admin_blind_id", myBlindId)
                    }.toString()
                    val ackBytes = ackPayload.toByteArray(Charsets.UTF_8)
                    val ackConn = (URL("$relayBase/api/relay/ack").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        doOutput = true
                        connectTimeout = 6000
                        readTimeout = 6000
                        setRequestProperty("Content-Type", "application/json")
                    }
                    if (!applySignedAuthHeaders(ackConn, "POST", "/api/relay/ack", ackBytes)) {
                        ackConn.disconnect()
                        continue
                    }
                    ackConn.outputStream.use { it.write(ackBytes) }
                    val ackCode = ackConn.responseCode
                    ackConn.disconnect()
                    Log.i(TAG, "BgVaultSeal: Sealed directly to desk.db + Burn-on-ACK ($ackCode) completed for msg=$msgId")
                } catch (ackErr: Exception) {
                    Log.w(TAG, "BgVaultSeal: ACK error for $msgId: ${ackErr.message}")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "BgVaultSeal error: ${e.message}")
        }
    }

    private fun sendDisabledFeatureRejectInBackground(
        rawTicketId: String,
        isRemoteDesktop: Boolean,
        isDirectPtt: Boolean
    ) {
        Thread {
            try {
                val cleanTicket = rawTicketId.trim().removePrefix("#").lowercase()
                if (cleanTicket.isEmpty()) return@Thread
                val roomName = if (isRemoteDesktop) "whitedesk_rd_$cleanTicket" else "whitedesk_call_$cleanTicket"
                val targetMode = when {
                    isRemoteDesktop -> "rd_disabled_by_user"
                    isDirectPtt -> "ptt_disabled_by_user"
                    else -> "call_disabled_by_user"
                }
                val payload = JSONObject().apply {
                    put("roomName", roomName)
                    put("role", "callee")
                    put("signalType", "reject")
                    put("sdp", "")
                    put("targetMode", targetMode)
                }.toString()
                val payloadBytes = payload.toByteArray(Charsets.UTF_8)

                val conn = (URL("https://api.whitedesk.one/api/signal").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 5000
                    readTimeout = 5000
                    setRequestProperty("Content-Type", "application/json")
                }
                if (!applySignedAuthHeaders(conn, "POST", "/api/signal", payloadBytes)) {
                    conn.disconnect()
                    return@Thread
                }
                conn.outputStream.use { it.write(payloadBytes) }
                val code = conn.responseCode
                conn.disconnect()
                Log.i(TAG, "Sent silent disabled-feature reject ($targetMode -> HTTP $code) for room=$roomName")
            } catch (e: Exception) {
                Log.w(TAG, "Failed to send disabled-feature reject: ${e.message}")
            }
        }.start()
    }
}
