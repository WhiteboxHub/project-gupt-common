# Repository boundaries

| Concern | Owning repository |
|---|---|
| Audio wire format, message names and schemas | project-gupt-common |
| Shared API contracts and compatibility rules | project-gupt-common |
| Microphone capture and audio device selection | project-gupt-windows-app / project-gupt-mac |
| OS permissions, audio encoding adapters and UI | respective desktop app |
| Speech-to-text provider implementations | project-gupt-ai |
| Intent classification | project-gupt-ai |
| LangGraph orchestration and routing | project-gupt-ai |
| Specialist agent implementations and tools | project-gupt-ai |

## Dependency direction

Desktop apps and Gupt AI consume the shared contracts. Common must not depend on any of the other repositories.

Common should remain language-neutral where possible (JSON Schema and protocol documentation) because the clients and service may use different implementation languages.

| Remote desktop framing, shared C++ codecs, message stream parser | project-gupt-common |
| Signaling and relay executable service | project-gupt-common/services/signaling |
| Screenshot bridge framing and payload contracts, backend lifecycle contract | project-gupt-common |
| Winsock, named pipe, process and WIC adapters | project-gupt-windows-app |
