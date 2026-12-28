# 🤖 AGENT.md — Sia Autonomous Agent & Multi-Model Orchestrator Spec

> **Sia AI** is a multi-model assistant with chat, voice, memory, and connected-device tools. Its available actions depend on configuration, browser permissions, companion connections, and provider availability.

---

## 🏛️ 1. Architecture Overview

```mermaid
graph TD
    Client["Client Interfaces<br/>(Web / Voice HUD / CLI)"] --> Gateway["Express Server Gateway<br/>(server/index.js)"]

    subgraph "Intelligent Dispatch & Superpower Routing"
        Gateway --> FastPath["Deterministic Intent Dispatcher<br/>(server/fastDispatcher.js)"]
        Gateway --> SSEStream["SSE Token & Reasoning Stream<br/>(/api/chat/stream)"]
        Gateway --> Consensus["Council of AI Deliberation<br/>(/api/chat/consensus)"]
        Gateway --> DeviceLoop["Autonomous Device Agent Loop<br/>(server/deviceControl/agentLoop.js)"]
    end

    subgraph "Execution & Extensibility Layer"
        DeviceLoop --> ToolRegistry["Registered Action Tools<br/>(server/deviceControl/actionRegistry.js)"]
        ToolRegistry --> SystemActions["System & Shell Control"]
        ToolRegistry --> WebApps["Web & App Automation"]
        ToolRegistry --> VisionGrounding["Vision Coordinate Grounding"]
        ToolRegistry --> MCPPool["Model Context Protocol (MCP)"]
    end

    subgraph "Dual-Tier Memory & Knowledge Store"
        Gateway --> BrainStore["BrainStore Session State<br/>(data/sessions/<id>/brain-state.json)"]
        Gateway --> KnowledgeGraph["Long-Term Knowledge Graph<br/>(data/knowledge.json)"]
    end
```

---

## ⚡ 2. Core Subsystems

### 2.1 Fast-Path Direct Intent Dispatcher (`server/fastDispatcher.js`)
- **Latency**: Recognized deterministic actions avoid model inference, but execution time varies by action, browser, device, and connection.
- **Matched Intents**:
  - **App & Web Launching**: `open/launch/go to <app>` (e.g. YouTube, Spotify, WhatsApp, Flipkart, Amazon, Gmail, Netflix, Discord).
  - **Shopping & E-Commerce**: Search and compare accessible listings, inspect a specific product, and add it to the cart after site access is approved. Checkout requires a separate review and approval.
  - **Media Playback**: `play <song/video> on youtube/spotify`.
  - **Shell Execution**: Registered commands and scripts are approval-gated.
  - **Telephony & Calling**: `call <number/contact>`, `dial <number>`.
  - **System Volume & Screenshots**: `mute`, `unmute`, `take screenshot`.
  - **Compound Chaining**: `open youtube and play lo-fi and mute volume`.

### 2.2 Autonomous Device Agent Loop (`server/deviceControl/agentLoop.js`)
- **Multi-Turn Function Calling**: Handles complex, multi-step tasks across host Windows OS and paired Android devices.
- **Execution Directives**:
  - **Approval gates**: Risky actions and external communications pause for approval; Sia asks for missing details instead of inventing them.
  - **Window reuse**: The browser companion reuses a matching open site tab and opens one only when no matching tab exists.
  - **Strict Anti-Hallucination**: Reports tool outcomes grounded strictly in verified programmatic execution results.

### 2.3 Real-Time SSE Token Streaming (`/api/chat/stream`)
- Streams response tokens when the selected provider supports streaming; latency depends on the provider and network.
- Some providers expose separate reasoning metadata. This is provider-dependent and is not available on every model or request.
- **Interactive Markdown & Code Syntax**: Automatically parses fenced code blocks with language tags and copy-to-clipboard buttons.

### 2.4 "Council of AI" Multi-Model Consensus Engine (`server/consensusEngine.js`)
- Uses the specialist models configured in the project and runs independent requests concurrently.
- Sia synthesizes successful responses; provider failures can reduce the number of available perspectives.

---

## 🛠️ 3. Registered Tool Capabilities (`actionRegistry.js`)

| Category | Available Tools | Description |
| :--- | :--- | :--- |
| **System & Shell** | `run_command`, `run_script`, `take_screenshot`, `set_volume`, `get_system_info` | Execute terminal commands, capture screen, adjust sound, and query specs. |
| **Filesystem** | `list_dir`, `read_file`, `write_file`, `move_file`, `delete_file` | File operations confined to the configured `SIA_DEVICE_ROOT`. |
| **Web & Browsing** | `open_url`, `open_app`, `search_web`, `ui_read_screen`, `ui_click` | Browser tasks use the companion and site-specific user permission; search results and page content can be incomplete. |
| **Communication** | `send_whatsapp_message`, `read_whatsapp_messages`, `place_call`, `send_instagram_message` | WhatsApp messaging, automated telecom dialers, and social messaging. |
| **UI Automation** | `ui_click`, `ui_type`, `ui_press_key`, `ground_ui_element`, `verify_action_result` | Coordinate-based input, keystroke typing, and visual verification. |
| **Model Context Protocol** | Dynamic MCP Tools (GitHub, Postgres, Brave Search, etc.) | External community tool discovery via `data/mcp_servers.json`. |

---

## 🧠 4. Memory & Knowledge Graph Architecture

Sia utilizes a **dual-tier memory model**:

```
data/
├── knowledge.json                              <-- Global long-term knowledge graph
├── mcp_servers.json                            <-- External MCP server configurations
└── sessions/
    └── <sessionId>/
        ├── brain-state.json                    <-- Machine-readable session state
        ├── brain.md                            <-- Human-readable markdown mirror
        └── knowledge.json                      <-- Per-session extracted knowledge
```

### Knowledge Graph Structure (`server/memory/knowledgeGraph.js`)
- **User Profile & Preferences**: Name, coding style, interface preferences.
- **Active Projects**: Tracked repositories, ongoing implementations, and technical stacks.
- **Contacts**: Telephone numbers, emails, handles, and affiliations.
- **Persistent Facts**: Facts may be written by memory features and are scoped to the signed-in session; review and remove saved facts from the Memory Graph.

---

## 🎙️ 5. Live Voice

- **Continuous Hands-Free Interaction**: Glowing reactive arc-reactor orb visualizer.
- **Optional wake phrase**: While Live Voice is open, users can speak a request directly; saying "Sia" is optional.
- **Speech interruption**: Live Voice pauses microphone capture during Sia's spoken reply. The user can interrupt with the on-screen control; spoken barge-in is not currently supported.
- **Automatic turn end**: The browser-recognition path waits for final speech plus a pause; the audio-recording fallback uses voice activity detection. Browser support, microphone permissions, and background noise affect results.
- **Multi-Engine TTS**: Supports browser native speech synthesis and high-fidelity neural voices via ElevenLabs.

---

## 🌐 6. API Endpoints Quick Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/chat` | Standard single-turn chat with auto-routing. |
| `POST` | `/api/chat/stream` | Server-Sent Events (SSE) token and reasoning streaming. |
| `POST` | `/api/chat/consensus` | Multi-model Council of AI parallel deliberation. |
| `POST` | `/api/files/process` | Multimodal parser for images (Base64), CSVs, PDFs, and code. |
| `GET` | `/api/models` | Current model catalog and task categories; count and provider availability vary. |
| `GET` | `/api/memory/knowledge` | Retrieve user preferences, projects, contacts, and facts. |
| `POST` | `/api/memory/knowledge` | Manually add a persistent fact to the knowledge graph. |
| `DELETE`| `/api/memory/knowledge/:id` | Remove a fact from the knowledge graph. |
| `GET` | `/api/mcp/servers` | Discover active Model Context Protocol tool servers. |
| `POST` | `/api/device/command` | Trigger direct autonomous device agent loop. |

---

## 🚀 7. Running & Testing

```bash
# 1. Install dependencies
npm install

# 2. Start Sia Orchestrator
npm start

# 3. Access Web & Voice UI
http://localhost:3000
```
