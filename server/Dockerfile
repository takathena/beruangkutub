FROM golang:1.24-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -o /beruangkutub-server .

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=builder /beruangkutub-server /usr/local/bin/beruangkutub-server
COPY adm4.csv ./
COPY profiles ./profiles
EXPOSE 8080
CMD ["/usr/local/bin/beruangkutub-server"]
