import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import * as Sentry from "npm:@sentry/deno";
import { personFirstName } from "../_shared/documentEmailCard.ts";
import { sendPushToEmployees } from "../_shared/fcm.ts";
import { formatDateOnlyLong } from "../_shared/formatDateOnly.ts";
import {
  formatJobClock,
  jobFrequencyLabel,
  isWithinOneHourReminderWindow,
  jobHasDeposit,
  jobPropertyAddress,
  jobServiceLabel,
  jobStartUtc,
  renderJobReminderEmail,
  type JobNotice,
  type JobReminderDeposit,
} from "../_shared/jobConfirmationCard.ts";
import { jobOrigin, logJobMessage } from "../_shared/jobMessageLog.ts";
import { resolveJobPdfUrl } from "../_shared/resolveQuickQuoteViewUrl.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Sentry.init({
  dsn: "https://ce035a76b6157a602d88c53eab6570e4@o4509804047958016.ingest.us.sentry.io/4510552540971008",
  environment: Deno.env.get("SUPABASE_URL")?.includes("staging") ? "staging" : "production",
  tracesSampleRate: 0.1,
});

type JobRow = {
  id: string;
  job_number: string | null;
  user_id: string;
  service_type: string;
  scheduled_date: string;
  start_time: string | null;
  end_time: string | null;
  client_name: string | null;
  client_email: string | null;
  client_phone: string | null;
  job_type: string | null;
  recurring_frequency: string | null;
  deposit_required: boolean | null;
  deposit_amount: number | null;
  deposit_invoice_id: string | null;
  property_street: string | null;
  property_apt: string | null;
  property_city: string | null;
  property_state: string | null;
  property_zip: string | null;
  assigned_employees: string[] | unknown;
  status: string;
  estimate_id?: string | null;
  walkthrough_id?: string | null;
};

type EmployeeRow = {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
};

type ReminderType = "reminder_24h" | "reminder_day_of";

function normalizeEmployeeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === "string" ? item : (item as { id?: string })?.id))
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

function formatTime(timeStr: string | null): string {
  if (!timeStr) return "";
  const [hours, minutes] = timeStr.split(":");
  const hour = parseInt(hours, 10);
  const ampm = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minutes} ${ampm}`;
}

function formatDate(dateStr: string, timezone = "America/New_York"): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const dateAtMidday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: timezone,
  }).format(dateAtMidday);
}

function formatAddress(job: JobRow): string {
  const apt = job.property_apt ? ` ${job.property_apt}` : "";
  const cityStateZip = [job.property_city, job.property_state, job.property_zip].filter(Boolean).join(", ");
  return [job.property_street ? `${job.property_street}${apt}` : "", cityStateZip].filter(Boolean).join(", ");
}

function wrapEmail(title: string, body: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:20px;font-family:Arial,sans-serif;background:#f9fafb;">
  <div style="max-width:640px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="padding:16px 20px;background:#1e3a8a;color:#fff;"><h2 style="margin:0;font-size:20px;">${title}</h2></div>
    <div style="padding:20px;color:#111827;line-height:1.6;">${body}</div>
    <div style="padding:12px 20px;background:#f3f4f6;color:#6b7280;font-size:12px;">Thunder Pro automatic notification</div>
  </div>
</body>
</html>`;
}

async function sendEmailViaSMTP(toEmail: string, subject: string, htmlContent: string): Promise<void> {
  const smtpHost = "email-smtp.us-east-2.amazonaws.com";
  const smtpPort = 587;
  const smtpUser = Deno.env.get("AWS_SES_SMTP_USERNAME") || "";
  const smtpPass = Deno.env.get("AWS_SES_SMTP_PASSWORD") || "";
  const fromEmail = '"Thunder Pro" <info@thunderpro.co>';

  if (!smtpUser || !smtpPass) throw new Error("AWS SES SMTP credentials are missing.");

  let conn: Deno.TcpConn | null = null;
  let tlsConn: Deno.TlsConn | null = null;

  try {
    conn = await Deno.connect({ hostname: smtpHost, port: smtpPort });
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const readResponse = async (connection: Deno.TcpConn | Deno.TlsConn) => {
      const buffer = new Uint8Array(4096);
      const n = await connection.read(buffer);
      return decoder.decode(buffer.subarray(0, n || 0));
    };

    const sendCommand = async (connection: Deno.TcpConn | Deno.TlsConn, command: string) => {
      await connection.write(encoder.encode(command + "\r\n"));
      const response = await readResponse(connection);
      const code = response.substring(0, 3);
      if (code.startsWith("4") || code.startsWith("5")) {
        throw new Error(`SMTP Error ${code}: ${response.trim()}`);
      }
      return response;
    };

    await readResponse(conn);
    await sendCommand(conn, "EHLO thunderpro.co");
    await sendCommand(conn, "STARTTLS");
    tlsConn = await Deno.startTls(conn, { hostname: smtpHost });
    await sendCommand(tlsConn, "EHLO thunderpro.co");
    await tlsConn.write(encoder.encode("AUTH LOGIN\r\n"));
    await readResponse(tlsConn);
    await sendCommand(tlsConn, btoa(smtpUser));
    await sendCommand(tlsConn, btoa(smtpPass));
    await sendCommand(tlsConn, "MAIL FROM:<info@thunderpro.co>");
    await sendCommand(tlsConn, `RCPT TO:<${toEmail}>`);
    await sendCommand(tlsConn, "DATA");

    const headers = [
      `From: ${fromEmail}`,
      `To: ${toEmail}`,
      `Subject: ${subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=UTF-8",
      "",
    ].join("\r\n");

    await tlsConn.write(encoder.encode(headers + "\r\n"));
    const bytes = encoder.encode(htmlContent);
    for (let i = 0; i < bytes.length; i += 4096) {
      await tlsConn.write(bytes.slice(i, Math.min(i + 4096, bytes.length)));
    }
    await tlsConn.write(encoder.encode("\r\n.\r\n"));
    await readResponse(tlsConn);
    await sendCommand(tlsConn, "QUIT");
    tlsConn.close();
  } catch (error) {
    try {
      if (tlsConn) tlsConn.close();
      if (conn) conn.close();
    } catch { /* ignore */ }
    throw error;
  }
}

function buildEmployeeReminderEmail(
  job: JobRow,
  employee: EmployeeRow,
  companyName: string,
  reminderType: ReminderType,
  timezone: string,
): { subject: string; html: string } {
  const schedule = `${formatDate(job.scheduled_date, timezone)}${job.start_time ? ` at ${formatTime(job.start_time)}` : ""}`;
  const address = formatAddress(job) || "N/A";
  const clientName = job.client_name || "Client";
  const employeeName = `${employee.first_name} ${employee.last_name}`.trim();
  const whenLabel = reminderType === "reminder_24h" ? "tomorrow" : "today";

  return {
    subject: `Job reminder — ${whenLabel} — ${job.job_number || companyName}`,
    html: wrapEmail(
      `Job reminder (${whenLabel})`,
      `<p>Hi ${employeeName},</p>
      <p>You have a job assigned for <strong>${whenLabel}</strong>:</p>
      <p><strong>Client:</strong> ${clientName}</p>
      <p><strong>Date/Time:</strong> ${schedule}</p>
      <p><strong>Address:</strong> ${address}</p>
      <p><strong>Service:</strong> ${job.service_type}</p>`,
    ),
  };
}

function publicPayUrl(paymentToken: string | null | undefined, invoiceId: string): string {
  const publicAppUrl = Deno.env.get("PUBLIC_APP_URL") ||
    Deno.env.get("APP_URL") ||
    "https://app.staging.thunderpro.co";
  return `${publicAppUrl}/invoice/payment/${paymentToken || invoiceId}`;
}

async function resolveReminderDeposit(
  supabase: ReturnType<typeof createClient>,
  job: JobRow,
): Promise<{ state: JobReminderDeposit; payUrl: string | null }> {
  if (!jobHasDeposit(job.deposit_required, job.deposit_amount) || !job.deposit_invoice_id) {
    return jobHasDeposit(job.deposit_required, job.deposit_amount)
      ? { state: "pending", payUrl: null }
      : { state: "paid", payUrl: null };
  }

  const { data: invoice } = await supabase
    .from("invoices")
    .select("id, payment_token, status")
    .eq("id", job.deposit_invoice_id)
    .maybeSingle();

  if (!invoice || invoice.status === "Paid" || invoice.status === "Cancelled") {
    return { state: "paid", payUrl: null };
  }

  return { state: "pending", payUrl: publicPayUrl(invoice.payment_token, invoice.id) };
}

function reminderNotice(
  job: JobRow,
  companyName: string,
  timezone: string,
  payDepositUrl: string | null,
): JobNotice {
  return {
    companyName,
    clientName: job.client_name || "",
    clientEmail: job.client_email || "",
    clientPhone: job.client_phone || "",
    address: jobPropertyAddress({
      street: job.property_street,
      apt: job.property_apt,
      city: job.property_city,
      state: job.property_state,
      zip: job.property_zip,
    }),
    dateLabel: formatDateOnlyLong(job.scheduled_date, timezone),
    startTime: formatJobClock(job.start_time),
    endTime: formatJobClock(job.end_time),
    serviceType: jobServiceLabel(job.service_type),
    frequencyLabel: jobFrequencyLabel(job.job_type, job.recurring_frequency),
    depositRequired: !!job.deposit_required,
    depositAmount: job.deposit_amount,
    payDepositUrl,
    pdfUrl: resolveJobPdfUrl(job.id),
  };
}

async function processJobReminder(
  supabase: ReturnType<typeof createClient>,
  job: JobRow,
  reminderType: ReminderType,
  timezone: string,
  companyName: string,
  ownerFirstName: string,
): Promise<boolean> {
  const { data: alreadySent } = await supabase
    .from("job_notifications_sent")
    .select("id")
    .eq("job_id", job.id)
    .eq("type", reminderType)
    .maybeSingle();

  const base = {
    jobId: job.id,
    jobNumber: job.job_number,
    origin: jobOrigin(job),
    estimateId: job.estimate_id ?? null,
    walkthroughId: job.walkthrough_id ?? null,
    reminderType,
    channel: "email",
  };

  if (alreadySent) {
    logJobMessage("reminder_email", { ...base, audience: "client", result: "skipped", reason: "already_sent" });
    return false;
  }

  const employeeIds = normalizeEmployeeIds(job.assigned_employees);
  if (employeeIds.length > 0) {
    const { data: employees } = await supabase
      .from("employees")
      .select("id, first_name, last_name, email")
      .in("id", employeeIds);

    for (const employee of (employees || []) as EmployeeRow[]) {
      if (!employee.email) continue;
      const mail = buildEmployeeReminderEmail(job, employee, companyName, reminderType, timezone);
      await sendEmailViaSMTP(employee.email, mail.subject, mail.html);
      logJobMessage("reminder_email", { ...base, audience: "employee", employeeId: employee.id, result: "sent" });
    }

    // Also push-notify assigned employees (best-effort; email is still the record of truth).
    try {
      const whenLabel = reminderType === "reminder_24h" ? "tomorrow" : "today";
      const schedule = `${formatDate(job.scheduled_date, timezone)}${job.start_time ? ` at ${formatTime(job.start_time)}` : ""}`;
      await sendPushToEmployees(supabase, employeeIds, {
        title: `Job reminder (${whenLabel})`,
        body: `${job.job_number ? `Job ${job.job_number}` : "You have a job"} ${whenLabel}: ${schedule}.`,
        data: { type: "job_reminder", job_id: job.id },
      });
    } catch (e) {
      console.error(`Push reminder failed for job ${job.id}:`, e);
    }
  }

  if (reminderType === "reminder_24h" || reminderType === "reminder_day_of") {
    const deposit = await resolveReminderDeposit(supabase, job);
    const notice = reminderNotice(job, companyName, timezone, deposit.payUrl);
    const when = reminderType === "reminder_day_of" ? "today" : "tomorrow";
    const { data: authUser } = await supabase.auth.admin.getUserById(job.user_id);
    const ownerEmail = authUser?.user?.email;
    if (ownerEmail) {
      const ownerMail = renderJobReminderEmail("owner", personFirstName(ownerFirstName) || "there", notice, deposit.state, when);
      await sendEmailViaSMTP(ownerEmail, ownerMail.subject, ownerMail.html);
      logJobMessage("reminder_email", {
        ...base,
        audience: "owner",
        result: "sent",
        template: `job_reminder_${when}_${deposit.state === "pending" ? "deposit_pending" : "deposit_paid"}`,
      });
    } else {
      logJobMessage("reminder_email", { ...base, audience: "owner", result: "skipped", reason: "owner_email_not_found" });
    }

    if (job.client_email) {
      const clientMail = renderJobReminderEmail(
        "client",
        personFirstName(job.client_name) || "there",
        notice,
        deposit.state,
        when,
      );
      await sendEmailViaSMTP(job.client_email, clientMail.subject, clientMail.html);
      logJobMessage("reminder_email", {
        ...base,
        audience: "client",
        result: "sent",
        template: `job_reminder_${when}_${deposit.state === "pending" ? "deposit_pending" : "deposit_paid"}`,
      });
    } else {
      logJobMessage("reminder_email", { ...base, audience: "client", result: "skipped", reason: "no_client_email" });
    }
  }

  await supabase.from("job_notifications_sent").insert({
    job_id: job.id,
    type: reminderType,
  });

  return true;
}

const handler = async (req: Request): Promise<Response> => {
  return await Sentry.withScope(async () => {
    Sentry.setTag("function", "send-job-reminders");

    if (req.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      const supabase = createClient(
        Deno.env.get("SUPABASE_URL") ?? "",
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      );

      let scope: "daily" | "starting_soon" = "daily";
      if (req.method === "POST") {
        try {
          const body = await req.json();
          if (body?.scope === "starting_soon") scope = "starting_soon";
        } catch {
          scope = "daily";
        }
      }

      const now = new Date();
      const tomorrow = new Date(now);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      const tomorrowDate = tomorrow.toISOString().split("T")[0];
      const windowStart = new Date(now);
      windowStart.setUTCDate(windowStart.getUTCDate() - 1);
      const windowEnd = new Date(now);
      windowEnd.setUTCDate(windowEnd.getUTCDate() + 1);

      let sentCount = 0;

      if (scope === "daily") {
        const { data: jobs24h, error: err24h } = await supabase
          .from("jobs")
          .select("*")
          .eq("status", "upcoming")
          .eq("scheduled_date", tomorrowDate);

        if (err24h) throw err24h;

        for (const job of (jobs24h || []) as JobRow[]) {
          try {
            const { data: profile } = await supabase
              .from("profiles")
              .select("company_name, timezone, first_name")
              .eq("user_id", job.user_id)
              .maybeSingle();

            const sent = await processJobReminder(
              supabase,
              job,
              "reminder_24h",
              profile?.timezone || "America/New_York",
              profile?.company_name || "Thunder Pro",
              profile?.first_name || "",
            );
            if (sent) sentCount++;
          } catch (e) {
            console.error(`Failed 24h reminder for job ${job.id}:`, e);
          }
        }
      }

      if (scope === "starting_soon") {
        const { data: jobsSoon, error: errSoon } = await supabase
          .from("jobs")
          .select("*")
          .in("status", ["today", "upcoming"])
          .gte("scheduled_date", windowStart.toISOString().split("T")[0])
          .lte("scheduled_date", windowEnd.toISOString().split("T")[0]);

        if (errSoon) throw errSoon;

        for (const job of (jobsSoon || []) as JobRow[]) {
          try {
            const { data: profile } = await supabase
              .from("profiles")
              .select("company_name, timezone, first_name")
              .eq("user_id", job.user_id)
              .maybeSingle();

            const timezone = profile?.timezone || "America/New_York";
            const start = jobStartUtc(job.scheduled_date, job.start_time, timezone);
            if (!start || !isWithinOneHourReminderWindow(now, start)) continue;

            const sent = await processJobReminder(
              supabase,
              job,
              "reminder_day_of",
              timezone,
              profile?.company_name || "Thunder Pro",
              profile?.first_name || "",
            );
            if (sent) sentCount++;
          } catch (e) {
            console.error(`Failed one-hour reminder for job ${job.id}:`, e);
          }
        }
      }

      return new Response(JSON.stringify({ success: true, sent: sentCount }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (error: unknown) {
      Sentry.captureException(error);
      return new Response(JSON.stringify({ error: (error as Error).message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  });
};

serve(handler);
