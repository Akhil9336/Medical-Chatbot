FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .

RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN mkdir -p /app/instance

VOLUME ["/app/instance"]

EXPOSE 8080

CMD ["python", "app.py"]
