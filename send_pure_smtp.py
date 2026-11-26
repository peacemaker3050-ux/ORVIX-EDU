import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

SMTP_USER = "vikingrise2005@gmail.com"
SMTP_PASS = "fxsmbhjlplynjjdl"

def send_verification_email(to_email, username, code):
    msg = MIMEMultipart("alternative")
    msg["Subject"] = f"كود تفعيل حساب ORVIX EDU: {code}"
    msg["From"] = f"ORVIX EDU <{SMTP_USER}>"
    msg["To"] = to_email

    html_content = f"""
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head><meta charset="UTF-8"></head>
    <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0b1120; margin: 0; padding: 30px 10px; color: #f8fafc;">
        <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; background: #0f172a; border-radius: 20px; border: 1.5px solid rgba(59, 130, 246, 0.3); box-shadow: 0 10px 30px rgba(0,0,0,0.5); overflow: hidden;">
            <tr>
                <td style="padding: 30px 24px; text-align: center; background: linear-gradient(135deg, rgba(59,130,246,0.15) 0%, rgba(29,78,216,0.05) 100%); border-bottom: 1px solid rgba(255,255,255,0.08);">
                    <h1 style="color: #60a5fa; margin: 0 0 6px 0; font-size: 26px; font-weight: 800; letter-spacing: 1px;">ORVIX EDU</h1>
                    <div style="color: #94a3b8; font-size: 13px; font-weight: 600;">كلية الهندسة بشبرا - جامعة بنها 🏛️</div>
                </td>
            </tr>
            <tr>
                <td style="padding: 30px 24px;">
                    <p style="font-size: 15px; color: #e2e8f0; line-height: 1.6; margin: 0 0 16px 0;">
                        أهلاً بك يا <b>{username}</b> 👋
                    </p>
                    <p style="font-size: 14px; color: #94a3b8; line-height: 1.6; margin: 0 0 24px 0;">
                        استخدم كود التفعيل التالي لتأكيد بريدك الأكاديمي الرسمي وتفعيل حسابك على تطبيق <b>ORVIX EDU</b> والوصول لجداولك ومحاضراتك وإشعارات دفعتك:
                    </p>

                    <div style="background: rgba(59, 130, 246, 0.1); border: 2px dashed #3b82f6; border-radius: 14px; padding: 18px; text-align: center; margin: 0 auto 26px auto; max-width: 280px;">
                        <span style="font-size: 32px; font-weight: 900; letter-spacing: 10px; color: #38bdf8; font-family: monospace; display: inline-block; direction: ltr;">{code}</span>
                    </div>

                    <p style="font-size: 12px; color: #64748b; line-height: 1.5; margin: 0;">
                        ⚠️ هذا الكود صالح لمدة 15 دقيقة. إذا لم تكن قد طلبت هذا الكود، يمكنك تجاهل هذه الرسالة بأمان.
                    </p>
                </td>
            </tr>
            <tr>
                <td style="padding: 16px 24px; text-align: center; background: rgba(0,0,0,0.2); border-top: 1px solid rgba(255,255,255,0.05);">
                    <div style="font-size: 11px; color: #475569;">
                        ORVIX EDU Platform • Shoubra Faculty of Engineering
                    </div>
                </td>
            </tr>
        </table>
    </body>
    </html>
    """

    part = MIMEText(html_content, "html", "utf-8")
    msg.attach(part)

    with smtplib.SMTP("smtp.gmail.com", 587) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(SMTP_USER, to_email, msg.as_string())

if __name__ == "__main__":
    to = "hamdy447702@feng.bu.edu.eg"
    print(f"Sending OTP to {to}...")
    send_verification_email(to, "hamdy447702", "739201")
    print("SUCCESSFULLY_SENT_TO_OUTLOOK")
