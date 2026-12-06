export const CATEGORIES = ["Mi nối", "Keo & dung dịch", "Dụng cụ"] as const;

export const PRICE_RANGES = [
  { id: "low", label: "Dưới 100k", match: (p: number) => p < 100_000 },
  { id: "mid", label: "100k–150k", match: (p: number) => p >= 100_000 && p <= 150_000 },
  { id: "high", label: "Trên 150k", match: (p: number) => p > 150_000 },
];

// shortcut: suy loại từ tên; khi sản phẩm nhiều và đoán sai thì thêm cột "category" trong admin.
export function categoryOf(p: { name: string }): (typeof CATEGORIES)[number] {
  const name = p.name.toLowerCase().normalize("NFC");
  if (/^(keo|dung dịch|gel|serum|tẩy|nước)/.test(name)) return "Keo & dung dịch";
  return /^(mi|lông mi)(\s|$)/.test(name) ? "Mi nối" : "Dụng cụ";
}
