import { NextRequest, NextResponse } from "next/server";
import { tomorrowRangeVn, vnDateStr } from "@/data/booking";
import { mailConfigured, sendBookingMail } from "@/lib/mailer";
import { getSupabase } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

/**
 * Vercel Cron gọi mỗi tối: gửi email nhắc các lịch của ngày mai (chỉ lịch có email, mỗi lịch một lần).
 * Vercel tự gửi "Authorization: Bearer $CRON_SECRET"; thiếu CRON_SECRET thì từ chối để không ai gọi bừa được.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const db = getSupabase();
  if (!db || !mailConfigured()) return NextResponse.json({ ok: false }, { status: 503 });

  const { from, to } = tomorrowRangeVn(Date.now());
  const { data, error } = await db
    .from("bookings")
    .select("id, code, combo_name, price, customer_name, customer_email, starts_at")
    .eq("status", "confirmed")
    .is("reminded_at", null)
    .not("customer_email", "is", null)
    .gte("starts_at", new Date(from).toISOString())
    .lt("starts_at", new Date(to).toISOString());
  if (error) {
    console.error("[reminders]", error.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  let sent = 0;
  for (const b of data ?? []) {
    const t = new Date(b.starts_at as string);
    const time = t.toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
    const ok = await sendBookingMail(
      {
        code: b.code as string,
        name: b.customer_name as string,
        email: b.customer_email as string,
        combo: b.combo_name as string,
        date: vnDateStr(t.getTime()).split("-").reverse().join("/"),
        time,
        price: b.price as number,
      },
      "reminder"
    );
    if (ok) {
      await db.from("bookings").update({ reminded_at: new Date().toISOString() }).eq("id", b.id);
      sent++;
    }
  }
  return NextResponse.json({ ok: true, sent });
}
