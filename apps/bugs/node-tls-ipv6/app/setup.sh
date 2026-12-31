# A throwaway certificate for the stock server, made at build time.
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=stock -addext "subjectAltName=IP:::1" \
  -keyout /etc/service/stock-key.pem -out /etc/service/stock-cert.pem 2>/dev/null
