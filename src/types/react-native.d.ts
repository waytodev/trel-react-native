// Minimal ambient types for the two React Native exports this package touches, so the SDK
// builds without pulling react-native into devDependencies. Consumers get real types from RN.
declare module "react-native" {
  export const NativeModules: Record<string, unknown>;
  export const Platform: { OS: string };
}
