export function isCmsModelAssetPath(value: string) {
  return /^\/v1\/public\/media\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
    value,
  );
}
