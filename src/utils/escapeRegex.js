/** Escapes user input before it is used inside a Mongo `$regex`. */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
