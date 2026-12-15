export function headingModel(name: string) {
  return { model: name.trim().replace(/\s+API$/iu, '') };
}
