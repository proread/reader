1. a local first, AI reading environment that builds machinery for common cli agent products to search and reason over your readings, and a UI to read and verify information
2. extensible in natural language
3. works with claude code/codex/antigravity/any coding agent through simple pipes using the system prompt files, skills, and a lightweight cli
4. supports pdf/epub reading. standard reading features (highlights, notes etc)
5. note taking, note editing
6. provenance extends to md files
7. you can collaborate with AI to do most things you want to do
8. agent tutor features such as bidirectionally linked summarization, knowledge maps.

## ProRead: system design

**ProRead turns AI-assisted research from a chat interaction into a persistent, inspectable, corpus-grounded workflow.**

ProRead is a local-first, AI-native reading and research environment. A researcher opens a folder of PDFs and EPUBs, which ProRead extracts and indexes locally. General-purpose AI agents can then search and reason over this bounded corpus while the researcher reads, annotates, and verifies their outputs in the same workspace.

The system has three architectural layers:

1. **Local corpus and provenance.** ProRead provides ranked retrieval across the researcher's library. Every retrieved passage carries a citation that resolves to an exact location in the original document. Highlights and notes are stored as Markdown sidecars, while generated summaries and knowledge maps remain local, editable research artifacts.

2. **Model-agnostic agent interface.** A lightweight CLI exposes corpus search, note operations, and structured artifact operations to general-purpose coding agents. Instruction files and reusable skills teach Claude Code, Codex, Gemini CLI, and other agents how to use these capabilities. The research environment is therefore separated from the underlying model and vendor.

3. **Reading and verification interface.** ProRead places the agent beside the source reader. A researcher can follow a citation directly to its supporting passage, inspect the evidence, and revise the resulting artifact without leaving the workspace. Provenance extends beyond chat into notes, summaries, and knowledge maps.

**Natural-language extensibility.** Researchers can define new procedures as agent skills that combine retrieval, reasoning, artifact creation, and verification without adding application-specific code. Examples include bidirectionally linked summaries, knowledge maps, literature synthesis, and adversarial evaluation of research claims.

**Persistent research collaboration.** The primary unit of interaction is not an isolated model response, but a durable and verifiable research artifact. Shared state lives in the corpus and its associated files rather than inside one model's chat history. This allows researchers and different agents to iteratively develop, inspect, challenge, and refine the same body of work, including demanding tasks such as developing and falsifying causal-identification arguments.
