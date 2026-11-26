import sys
from mailer_server import send_verification_email

test_email = "hamdy447702@feng.bu.edu.eg"
print(f"Sending test OTP email to {test_email}...")
try:
    send_verification_email(test_email, "hamdy447702", "852963")
    print("EMAIL_SENT_SUCCESSFULLY")
except Exception as e:
    print(f"FAILED: {e}")
