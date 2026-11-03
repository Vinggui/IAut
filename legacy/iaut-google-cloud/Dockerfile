FROM node:lts-alpine

RUN apk add --no-cache openjdk11-jre npm bash && \
    npm install -g firebase-tools

WORKDIR /app

COPY . ./app

EXPOSE 4000 4400 4500 5000 5001 8080 8085 9000 9005

CMD sh