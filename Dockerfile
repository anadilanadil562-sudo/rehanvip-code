FROM python:3.12-slim
WORKDIR /app
COPY backend/app ./backend/app
COPY web ./web
ENV HOST=0.0.0.0 PYTHONUNBUFFERED=1
EXPOSE 8000
CMD ["python3", "backend/app/main.py"]
