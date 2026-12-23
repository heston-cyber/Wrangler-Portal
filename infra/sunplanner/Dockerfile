FROM python:3.13-slim
# rasterio, which reads tree heights where there is no scan, needs this library and the slim image leaves it out.
COPY --from=python:3.13 /usr/lib/x86_64-linux-gnu/libexpat.so.1 /usr/lib/x86_64-linux-gnu/
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py .
# Stop the build, not a visitor, if a library is missing.
RUN python -c "import area, rasterio, server"
USER nobody
EXPOSE 8080
CMD ["python", "-W", "ignore", "server.py"]
