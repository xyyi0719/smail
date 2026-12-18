/**
 * 发件人头像的小工具：色相档位 + 首字母。
 *
 * 色相按地址哈希取（同一发件人永远同色）——色板见 tokens.css 的 `--avatar-1..12`
 * （固定明度+彩度，只转色相，色弱用户也能靠明度区分）。
 *
 * ## 为什么是 12 档、为什么用 FNV-1a
 *
 * 8 档时 8 个发件人平均只有 5 个不同颜色（生日悖论），列表看上去一片同色；
 * 12 档把期望值抬到 6 个。哈希用 FNV-1a 而不是「乘 31 累加」：后者低位
 * 扩散差，相邻地址容易落进同一档。
 */
export const AVATAR_HUES = 12;

export function avatarHue(address: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < address.length; i += 1) {
    hash ^= address.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % AVATAR_HUES) + 1;
}

/** 头像上的那个字母：取名字（或邮箱）的第一个字符。 */
export function avatarInitial(text: string): string {
  return (text.trim().charAt(0) || "?").toUpperCase();
}
