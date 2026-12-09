#!/bin/bash
# Double-click this ONCE: sets Jarvis up to start by itself whenever you log in, then opens it. After this you never need Terminal.
cd "$(dirname "$0")" && exec bash scripts/setup-easy.sh
