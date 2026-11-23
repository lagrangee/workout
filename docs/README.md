# Documentation

Start with the documents that describe the product and its stable boundaries:

- [Product direction](product.md)
- [Architecture, code ownership, and authority boundaries](architecture.md)
- [Domain model](domain-model.md)
- [Design system](design-system.md)
- [Endurance prescription and external completion spec](specs/endurance-prescription-and-external-completion.md)

For operating or extending Workout Tracker:

- [Self-hosting on Cloudflare](deployment/self-hosting.md)
- [Workout Agent MCP setup](guides/agent-mcp.md)
- [Local Training Archive and sync contract](contracts/training-archive-v1.md)
- [Local Training Plan Projection v1](contracts/training-plan-local-v1.md)
- [Source validation](validation.md)
- [Recovery runbooks](recovery/)

The files under [`contracts/`](contracts/) are versioned behavior and wire
contracts. The short records under [`adr/`](adr/) explain durable architecture
decisions. Implementation plans, review handoffs, private receipts, and local
agent configuration are intentionally kept outside the public source tree.
