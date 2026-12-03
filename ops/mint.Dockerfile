# Use Node.js slim image for smaller size
FROM node:24.15.0-slim

# Set working directory
WORKDIR /app

# Install mint through Aikido Safe Chain, which checks packages for malware. The slim image needs curl for its installer. The installer is downloaded to a file first, so a failed download stops the build.
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL https://github.com/AikidoSec/safe-chain/releases/latest/download/install-safe-chain.sh -o /tmp/install-safe-chain.sh \
  && sh /tmp/install-safe-chain.sh --ci \
  && rm /tmp/install-safe-chain.sh \
  && export PATH="$HOME/.safe-chain/shims:$HOME/.safe-chain/bin:$PATH" \
  && npm install -g mint

ENV NODE_ENV=development
