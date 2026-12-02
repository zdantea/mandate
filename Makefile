AEVUM_RPC := https://rpc-test.qday.info

.PHONY: help test test-fork check shanghai demo-local web deploy-aevum

help: ## Show this list
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[36mmake %-14s\033[0m %s\n", $$1, $$2}'

test: ## Unit tests (local, no network)
	cd contracts && forge test --no-match-path 'test/fork/*'

test-fork: ## Tests against the real tUSD8 on a fork of Aevum
	cd contracts && forge test --match-path 'test/fork/*' --fork-url $(AEVUM_RPC)

shanghai: ## Fail if compiled bytecode uses Cancun opcodes
	cd contracts && forge build
	node tools/check-shanghai.mjs contracts/out

check: test test-fork shanghai ## Everything

demo-local: ## Full demo storyline on local anvil (start `anvil --hardfork shanghai` first)
	cd agent && pnpm install && pnpm demo:local

web: ## Run the web dashboard
	cd web && pnpm install && pnpm dev

deploy-aevum: ## Deploy to Aevum testnet. Needs ACCOUNT=<cast keystore name>
	@test -n "$(ACCOUNT)" || (echo "Set ACCOUNT=<name>. Create one with: cast wallet import <name> --interactive" && exit 1)
	cd contracts && forge script script/Deploy.s.sol --rpc-url $(AEVUM_RPC) --broadcast --legacy --account $(ACCOUNT)
