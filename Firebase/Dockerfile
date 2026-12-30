FROM node:24-alpine

WORKDIR /app

RUN apk add --no-cache openjdk25-jre
ENV JAVA_HOME=/usr/lib/jvm/java-25-openjdk
ENV PATH="${JAVA_HOME}/bin:${PATH}"

# Clean in the same layer so downloaded packages are not stored in the image.
RUN yarn global add firebase-tools && yarn cache clean
RUN firebase setup:emulators:firestore
RUN firebase setup:emulators:storage
RUN firebase setup:emulators:ui
