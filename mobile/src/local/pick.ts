import * as ImagePicker from 'expo-image-picker';

/** Opening the phone's camera or gallery. Null when the person backs out. */

export type From = 'camera' | 'gallery';

export async function pick(from: From, options: ImagePicker.ImagePickerOptions) {
  if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    throw new Error('Allow the camera for MovieCrew in your phone’s settings, then try again.');
  }
  const open = from === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const result = await open(options).catch(() => {
    throw new Error(from === 'camera' ? 'Your camera didn’t open. Use your camera app, then choose it from the gallery.' : 'Your gallery didn’t open. Try again.');
  });
  return result.canceled ? null : (result.assets[0] ?? null);
}
