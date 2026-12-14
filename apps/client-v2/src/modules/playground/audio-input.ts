export const audioUploadLimit = 25 * 1024 * 1024;
export const audioInputAccept = '.mp3,.mpga,.wav,.flac,.ogg,.m4a,.mp4,.webm';
const audioTypes: Record<string, readonly string[]> = {
  mp3: ['audio/mpeg', 'audio/mp3'],
  mpga: ['audio/mpeg'],
  wav: ['audio/wav', 'audio/x-wav', 'audio/wave'],
  flac: ['audio/flac', 'audio/x-flac'],
  ogg: ['audio/ogg'],
  m4a: ['audio/mp4', 'audio/x-m4a'],
  mp4: ['audio/mp4', 'video/mp4'],
  webm: ['audio/webm', 'video/webm'],
};
export function validAudioInput(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return (
    file.size > 0 &&
    file.size <= audioUploadLimit &&
    (audioTypes[extension]?.includes(file.type) ?? false)
  );
}
