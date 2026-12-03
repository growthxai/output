#!/bin/bash

# This is just a helper script to open a docker container and run node commands

set -e

cmd=$1

# Activates Aikido Safe Chain in the container shell, so every package install is checked for malware.
# pipefail stops the chain when curl fails, instead of sh exiting 0 on empty input.
# Single quotes keep $HOME and $PATH for the container shell to expand.
safe_chain='set -o pipefail && curl -fsSL https://github.com/AikidoSec/safe-chain/releases/latest/download/install-safe-chain.sh | sh -s -- --ci && export PATH="$HOME/.safe-chain/shims:$HOME/.safe-chain/bin:$PATH"'

# Attach a TTY only when there is one, so the script also runs from scripts and agents.
tty_flags=$([[ -t 0 && -t 1 ]] && echo '-it' || echo '')

if [[ $cmd == 'validate' ]]; then
  # use full node image so we have git
  docker run $tty_flags --rm --entrypoint bash \
    -v $(pwd):/app \
    -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    -w /app node:24.15.0 -c "$safe_chain && corepack enable && ./ops/validate.sh"

# Expose docs at http://localhost/
elif [[ $cmd == 'docs:mint' ]]; then
  docker build -f ./ops/mint.Dockerfile -t mint .
  docker run -it --rm --entrypoint bash \
    -v $(pwd):/app \
    -p 80:3000 \
    -w /app mint -c "cd ./docs/guides; mint dev"

elif [[ $cmd == 'dev' ]]; then
  printf "\e[1;35m\nStarting development environment\e[0m\n\n"

  # Same precedence as Compose interpolation: shell environment first, then .env
  temporal_address=${TEMPORAL_ADDRESS:-$(sed -n 's/^TEMPORAL_ADDRESS=//p' .env 2>/dev/null | tail -n 1)}
  catalog_id=${OUTPUT_CATALOG_ID:-$(sed -n 's/^OUTPUT_CATALOG_ID=//p' .env 2>/dev/null | tail -n 1)}
  if [[ -n $temporal_address ]]; then
    printf "\e[0;33mUsing remote Temporal. TEMPORAL_ADDRESS found in shell or .env, API and worker will connect to \"%s\" with TEMPORAL_API_KEY, TEMPORAL_NAMESPACE vars. Local Temporal still runs, but is unused.\e[0m\n" "$temporal_address"
    printf "\e[0;33mTask queue is \"%s\". Set a unique OUTPUT_CATALOG_ID in .env to avoid sharing it with other workers on the remote namespace.\e[0m\n\n" "${catalog_id:-main}"
  else
    printf "\e[2mUsing local Temporal. Set TEMPORAL_ADDRESS, TEMPORAL_API_KEY, TEMPORAL_NAMESPACE at .env to connect the API and worker to a remote server, and a unique OUTPUT_CATALOG_ID to avoid sharing its task queue.\e[0m\n\n"
  fi

  docker compose -f ./docker-compose.yml up

elif [[ $cmd == 'dev:destroy' ]]; then
  docker compose -f ./docker-compose.yml down -v

else
  docker run -it --rm --entrypoint bash \
    -v $(pwd):/app \
    --network host \
    --env-file=.env \
    -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    -w /app node:24.15.0 -c "$safe_chain && corepack enable && exec bash"
fi
