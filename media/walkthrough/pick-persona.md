# Optional: pick a persona

A persona is a **user profile** that biases which skills the router surfaces
first. It never hides a skill — only multiplies its score for the domains
that persona cares about.

Picking a persona also writes its `defaultEnabled` domain set to
`gemmaChatExp.skills.enabledDomains`, so the router's candidate pool
matches the mode you just picked. You can change either value later.

The quick-pick lists the personas Vertical C ships today — solo-founder,
startup CTO, freelance developer, and more. Pick **Skip** to leave both
settings untouched, or **Custom…** to enter a free-form id without
touching the enabled-domains list.
