FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8790

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY tsconfig.json ./
COPY src ./src
COPY data ./data

EXPOSE 8790

CMD ["node", "--import", "tsx", "src/server.ts"]
