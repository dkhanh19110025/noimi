import { NextRequest, NextResponse, after } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { combos } from "@/data/combos";
import { MAX_PENDING_PER_PHONE, vnIso } from "@/data/booking";
import { getSupabase } from "@/lib/supabase-server";
import { getFreeSlots } from "@/lib/availability-db";
import { applyPercent, pickDiscount } from "@/lib/discount";
import { getHistory } from "@/lib/discount-db";
import { clientIp } from "@/lib/customer";
import { sendBookingMail } from "@/lib/mailer";

export const dynamic = "force-dynamic";

/** Chuẩn hóa SĐT về dạng 0XXXXXXXXX. Trả về null nếu không hợp lệ. */
function normalizePhone(raw: string): string | null {
  let p = raw.replace(/[\s.\-()]/g, "");
  if (p.startsWith("+84")) p = "0" + p.slice(3);
  else if (p.startsWith("84") && p.length >= 11) p = "0" + p.slice(2);
  return /^0\d{9}$/.test(p) ? p : null;
}

const bodySchema = z.object({
  comboId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(1).max(20),
  email: z.string().trim().max(200).optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
  coupon: z.string().trim().max(20).optional().default(""),
});

function fail(status: number, code: string, message: string) {
  return NextResponse.json({ ok: false, code, error: message }, { status });
}

/** Tối đa 5 lần đặt lịch / giờ / IP: chống chiếm hết giờ bằng nhiều số điện thoại khác nhau */
const MAX_BOOKINGS_PER_IP_HOUR = 5;

/* POST /api/book */
export async function POST(req: NextRequest) {
  const db = getSupabase();
  if (!db) {
    return fail(503, "NOT_CONFIGURED", "Hệ thống chưa kết nối database.");
  }

  let body: z.infer<typeof bodySchema>;
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      return fail(400, "BAD_REQUEST", "Thiếu hoặc sai thông tin bắt buộc.");
    }
    body = parsed.data;
  } catch {
    return fail(400, "BAD_REQUEST", "Dữ liệu gửi lên không hợp lệ.");
  }

  const ipKey = "book:" + clientIp(req);
  const { count: ipCount } = await db
    .from("admin_login_attempts")
    .select("id", { count: "exact", head: true })
    .eq("ip", ipKey)
    .gt("attempted_at", new Date(Date.now() - 3600_000).toISOString());
  if ((ipCount ?? 0) >= MAX_BOOKINGS_PER_IP_HOUR) {
    return fail(429, "TOO_MANY", "Bạn đặt lịch quá nhiều lần, vui lòng thử lại sau hoặc nhắn Zalo cho tiệm.");
  }

  const combo = combos.find((c) => c.id === body.comboId);
  if (!combo) return fail(400, "BAD_REQUEST", "Combo không tồn tại.");

  const phone = normalizePhone(body.phone);
  if (!phone) return fail(400, "BAD_PHONE", "Số điện thoại không hợp lệ.");

  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
    return fail(400, "BAD_EMAIL", "Email không hợp lệ.");
  }

  try {
    // Chạy song song: tính giờ trống, đếm lịch sắp tới của SĐT
    const [free, countRes] = await Promise.all([
      getFreeSlots(db, body.date, combo.durationMinutes),
      db
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("customer_phone", phone)
        .eq("status", "confirmed")
        .gt("starts_at", new Date().toISOString()),
    ]);

    if (!free.includes(body.time)) {
      return fail(
        409,
        "SLOT_TAKEN",
        "Giờ này vừa có người đặt hoặc không còn nhận lịch. Vui lòng chọn giờ khác."
      );
    }

    const { count, error: countErr } = countRes;
    if (countErr) throw countErr;
    if ((count ?? 0) >= MAX_PENDING_PER_PHONE) {
      return fail(
        429,
        "TOO_MANY",
        `Số điện thoại này đã có ${count} lịch sắp tới. Tối đa ${MAX_PENDING_PER_PHONE} lịch.`
      );
    }

    // Giảm giá luôn tính ở server từ lịch sử trong database
    // shortcut: hai lần đặt gửi cùng lúc có thể cùng được giảm; admin thấy ghi chú ưu đãi trên từng lịch.
    const discount = pickDiscount(body.coupon, await getHistory(db, phone));
    if (!discount.ok) return fail(400, "BAD_COUPON", discount.error);
    const price = applyPercent(combo.price, discount.percent);
    const label = discount.percent ? `${discount.label} (-${discount.percent}%)` : "";

    const startsAt = new Date(vnIso(body.date, body.time));
    const endsAt = new Date(startsAt.getTime() + combo.durationMinutes * 60_000);
    const code = randomBytes(4).toString("hex").toUpperCase();

    const { error } = await db.from("bookings").insert({
      code,
      combo_id: combo.id,
      combo_name: combo.name,
      price,
      customer_name: body.name,
      customer_phone: phone,
      customer_email: body.email || null,
      note: [label && `[${label}]`, body.note].filter(Boolean).join(" ") || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      manage_token: randomBytes(24).toString("base64url"),
    });

    if (error) {
      // 23P01 = vi phạm ràng buộc chống trùng giờ (hai người bấm cùng lúc)
      if (error.code === "23P01") {
        return fail(
          409,
          "SLOT_TAKEN",
          "Giờ này vừa có người đặt. Vui lòng chọn giờ khác."
        );
      }
      throw error;
    }

    await db.from("admin_login_attempts").insert({ ip: ipKey });
    if (body.email) {
      const email = body.email;
      after(() =>
        sendBookingMail(
          { code, name: body.name, email, combo: combo.name, date: body.date.split("-").reverse().join("/"), time: body.time, price },
          "confirmed"
        )
      );
    }

    return NextResponse.json({ ok: true, bookingId: code, price, discount: label, message: "Đặt lịch thành công!" });
  } catch (err) {
    console.error("[POST /api/book]", (err as Error).message);
    return fail(500, "SERVER_ERROR", "Lỗi hệ thống. Vui lòng thử lại.");
  }
}
