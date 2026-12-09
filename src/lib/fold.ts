/** Lowercase, accent-free form so "nguyen" matches "Nguyễn". */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
}
