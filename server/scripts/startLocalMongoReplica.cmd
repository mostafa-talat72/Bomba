@echo off
rem MongoDB المحلي شغال كخدمة ويندوز (MongoDB) على 27017 بوضع replica set rs0،
rem فيعمل تلقائيًا مع كل إقلاع للجهاز — السكربت ده للتأكد/التشغيل اليدوي فقط.
rem (هيطلب موافقة Admin لتشغيل الخدمة لو متوقفة.)
netstat -ano | findstr ":27017 " | findstr LISTENING >nul
if %errorlevel%==0 (
  echo MongoDB listening on 27017 - OK
  exit /b 0
)
echo MongoDB not listening on 27017 - starting service (Admin prompt will appear)...
powershell -NoProfile -Command "Start-Process net -ArgumentList 'start MongoDB' -Verb RunAs -Wait"
timeout /t 3 /nobreak >nul
netstat -ano | findstr ":27017 " | findstr LISTENING >nul
if %errorlevel%==0 (
  echo MongoDB listening on 27017 - OK
) else (
  echo Still not listening - check service 'MongoDB' in services.msc
)
