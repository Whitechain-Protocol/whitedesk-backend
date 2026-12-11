import React from 'react';
import { StyleProp, ViewStyle } from 'react-native';
import Svg, { Path, Circle } from 'react-native-svg';

interface HeadphoneChatIconProps {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

export const HeadphoneChatIcon: React.FC<HeadphoneChatIconProps> = ({
  size = 36,
  color = '#1F6CE7',
  style,
}) => {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      style={style}
    >
      {/* Outer headband arc */}
      <Path
        d="M 16.5 37.0 A 35.0 35.0 0 0 1 83.5 37.0"
        stroke={color}
        strokeWidth={5.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Left & Right D-shaped ear cushions */}
      <Path
        d="M 13.5 37.0 H 16.5 A 2.0 2.0 0 0 1 18.5 39.0 V 56.0 A 2.0 2.0 0 0 1 16.5 58.0 H 13.5 A 6.0 6.0 0 0 1 7.5 52.0 V 43.0 A 6.0 6.0 0 0 1 13.5 37.0 Z"
        stroke={color}
        strokeWidth={5.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M 83.5 37.0 H 86.5 A 6.0 6.0 0 0 1 92.5 43.0 V 52.0 A 6.0 6.0 0 0 1 86.5 58.0 H 83.5 A 2.0 2.0 0 0 1 81.5 56.0 V 39.0 A 2.0 2.0 0 0 1 83.5 37.0 Z"
        stroke={color}
        strokeWidth={5.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Lower-left boom arm + circular hollow microphone */}
      <Path
        d="M 16.8 58.0 A 35.0 35.0 0 0 0 46.4 81.8"
        stroke={color}
        strokeWidth={5.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle
        cx={53.5}
        cy={82.5}
        r={7.2}
        stroke={color}
        strokeWidth={5.8}
      />
      {/* Inner speech bubble with bottom-right tail */}
      <Path
        d="M 60.0 66.6 A 22.0 22.0 0 1 1 67.8 59.9 L 73.2 74.2 Z"
        stroke={color}
        strokeWidth={5.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 3 crisp solid center dots */}
      <Circle cx={39.5} cy={47.0} r={3.8} fill={color} />
      <Circle cx={50.0} cy={47.0} r={3.8} fill={color} />
      <Circle cx={60.5} cy={47.0} r={3.8} fill={color} />
    </Svg>
  );
};
