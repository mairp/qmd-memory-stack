.PHONY: install uninstall dry-run verify lint help

help:
	@echo "make install     - run ./install.sh"
	@echo "make dry-run     - ./install.sh --dry-run"
	@echo "make uninstall   - ./uninstall.sh"
	@echo "make lint        - shellcheck (if installed) + bash -n on all scripts"
	@echo "make verify      - lint + dry-run"

install:
	./install.sh

dry-run:
	./install.sh --dry-run

uninstall:
	./uninstall.sh

lint:
	@for f in install.sh uninstall.sh lib/*.sh scripts/*.sh; do \
	  bash -n "$$f" && echo "bash -n OK: $$f" || exit 1; \
	done
	@command -v shellcheck >/dev/null 2>&1 && shellcheck -S warning install.sh uninstall.sh lib/*.sh scripts/*.sh || echo "(shellcheck not installed — ran bash -n only)"

verify: lint dry-run
