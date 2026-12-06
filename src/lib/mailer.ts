import "server-only";
import nodemailer from "nodemailer";
import { shop } from "@/data/shop";

export type MailOrder = {
  code: string;
  customer_name: string;
  customer_email: string;
  total: number;
  discount?: number;
  note?: string | null;
  items: { name: string; qty: number; price: number }[];
};

const vnd = (n: number) => new Intl.NumberFormat("vi-VN").format(n) + "đ";
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
function getTransport(user: string, pass: string) {
  // Dùng lại một kết nối cho các lần gửi sau (không bắt tay SMTP lại mỗi đơn).
  transport ??= nodemailer.createTransport({ service: "gmail", pool: true, maxConnections: 2, auth: { user, pass } });
  return transport;
}

export function mailConfigured(): boolean {
  return !!process.env.GMAIL_USER && !!process.env.GMAIL_APP_PASSWORD;
}

/** Gửi mail qua Gmail SMTP. Thiếu cấu hình thì bỏ qua (đơn vẫn được tạo). */
export async function sendOrderMail(order: MailOrder, kind: "placed" | "cancelled"): Promise<boolean> {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    console.warn("[mail] Chưa cấu hình GMAIL_USER / GMAIL_APP_PASSWORD, bỏ qua gửi mail.");
    return false;
  }
  const rows = order.items
    .map((i) => `<tr><td>${esc(i.name)} × ${i.qty}</td><td style="text-align:right">${vnd(i.price * i.qty)}</td></tr>`)
    .join("");
  const title = kind === "placed" ? "Đặt hàng thành công" : "Đơn hàng đã được hủy";
  const intro =
    kind === "placed"
      ? "Cảm ơn bạn đã đặt hàng. Tiệm sẽ liên hệ để bạn nhận hàng và thanh toán tại tiệm."
      : "Đơn hàng dưới đây đã được hủy.";
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px">
<h2>${title} · ${esc(order.code)}</h2>
<p>Chào ${esc(order.customer_name)},</p><p>${intro}</p>
<table style="width:100%;border-collapse:collapse">${rows}
${order.discount ? `<tr><td>Giảm giá</td><td style="text-align:right">-${vnd(order.discount)}</td></tr>` : ""}
<tr><td><b>Tổng</b></td><td style="text-align:right"><b>${vnd(order.total)}</b></td></tr></table>
${order.note ? `<p>Ghi chú: ${esc(order.note)}</p>` : ""}
<p style="color:#666">${esc(shop.name)} · ${esc(shop.address)}</p></div>`;

  return deliver(order.customer_email, `${title} ${order.code} · ${shop.name}`, html, `đơn ${order.code} (${kind})`);
}

async function deliver(to: string, subject: string, html: string, tag: string): Promise<boolean> {
  const user = process.env.GMAIL_USER!;
  try {
    const info = await getTransport(user, process.env.GMAIL_APP_PASSWORD!).sendMail({
      from: `"${shop.name}" <${user}>`,
      to,
      subject,
      html,
    });
    if (info.rejected.length > 0) {
      console.error(`[mail] Gmail từ chối địa chỉ nhận của ${tag}`);
      return false;
    }
    console.log(`[mail] đã gửi ${tag}`);
    return true;
  } catch (err) {
    console.error("[mail]", (err as Error).message);
    return false;
  }
}

export type MailBooking = {
  code: string;
  name: string;
  email: string;
  combo: string;
  /** dd/mm/yyyy và hh:mm theo giờ Việt Nam */
  date: string;
  time: string;
  price: number;
};

/** Mail xác nhận lịch hoặc nhắc lịch ngày mai. Thiếu cấu hình thì bỏ qua. */
export async function sendBookingMail(b: MailBooking, kind: "confirmed" | "reminder"): Promise<boolean> {
  if (!mailConfigured()) return false;
  const title = kind === "confirmed" ? "Đặt lịch thành công" : "Nhắc lịch hẹn ngày mai";
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px">
<h2>${title} · ${esc(b.code)}</h2>
<p>Chào ${esc(b.name)},</p>
<p>${kind === "confirmed" ? "Tiệm đã nhận lịch của bạn:" : "Tiệm nhắc bạn lịch hẹn:"}</p>
<p><b>${esc(b.combo)}</b><br>🗓️ ${esc(b.date)} lúc ${esc(b.time)}<br>💵 Trả tại tiệm: ${vnd(b.price)}</p>
<p>Cần đổi hoặc hủy lịch, bạn nhắn Zalo ${esc(shop.zaloPhone)} kèm mã lịch nhé.</p>
<p style="color:#666">${esc(shop.name)} · ${esc(shop.address)}</p></div>`;
  return deliver(b.email, `${title} ${b.code} · ${shop.name}`, html, `lịch ${b.code} (${kind})`);
}
