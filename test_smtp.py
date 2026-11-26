import smtplib
from email.mime.text import MIMEText

server = smtplib.SMTP('smtp.gmail.com', 587)
server.starttls()
server.login('vikingrise2005@gmail.com', 'fxsmbhjlplynjjdl')
print("SMTP_LOGIN_SUCCESSFUL")
server.quit()
