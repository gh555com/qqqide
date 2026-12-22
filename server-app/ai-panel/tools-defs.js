// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-defs.js — AI 工具定义（TOOL_DEFINITIONS + TOOL_CATEGORY + 辅助函数）
// 从 tools.js 拆分而来。工具执行逻辑见 tools-exec*.js
// ============================================================================

// ---- 获取 bridge（iframe 内通过 parent 访问）----
function getBridge() {
    try { return parent.qqqideBridge; } catch (_) { return null; }
}

// ══════════════════════════════════════════════════════════════
// Path resolution: project-relative → absolute
//   Accepts: /server-app/foo.js  |  {project}/server-app/foo.js  |  E:/full/path
//   Files outside project root MUST use full absolute paths.
// ══════════════════════════════════════════════════════════════
var __projectRootCache = null;
function _getProjectRoot() {
    if (__projectRootCache) return __projectRootCache;
    if (typeof questStore !== 'undefined' && questStore.getProjectRoot) {
        __projectRootCache = questStore.getProjectRoot().replace(/\\/g, '/').replace(/\/$/, '');
        return __projectRootCache;
    }
    return null;
}
function _resolveProjectPath(p) {
    if (!p || typeof p !== 'string') return p;
    // Already absolute (Windows drive letter or UNC)
    if (/^[A-Za-z]:[\\\/]/.test(p) || /^\\\\/.test(p)) return p;
    var root = _getProjectRoot();
    if (!root) return p; // can't resolve without project root
    // {project} or {p} prefix
    if (p.indexOf('{project}') === 0) return root + p.substring(9);
    if (p.indexOf('{p}') === 0) return root + p.substring(3);
    // Leading / means relative to project root
    if (p.charAt(0) === '/' || p.charAt(0) === '\\') return root + p;
    return p; // plain relative — pass through, let downstream handle
}

// ---- 跨面板写通知：写成功后登记到父窗口环形缓冲区 ----
function _notifyFileModified(filePath) {
    try {
        var p = window.parent || window;
        if (p.__qqq_fileModified && typeof _panelId !== 'undefined') {
            p.__qqq_fileModified(filePath, _panelId);
        }
    } catch (_) { }
}

// ============================================================
// ★ Output caps — single source of truth for AI-facing limits
//
// Two-tier architecture:
//   SAFETY NET  (ghrun/qz-spawn): 65536 — prevents memory blowup, never active
//   AI FACING  (here):           defined below — what the AI sees & interacts with
//
// ============================================================
// ★ AI-facing output caps — 唯一真理在 ContentGateway（content-gateway.js）
//   统一内容门: ContentGateway.CTX_CAP_CHARS (50K)
//   fetch 相关常量仅在 web fetch 场景使用，独立于 ContentGateway
// ============================================================
var OUTPUT_CAP_DEFAULT = (typeof ContentGateway !== 'undefined' ? ContentGateway.CTX_CAP_CHARS : 50000);
var OUTPUT_CAP_MAX = OUTPUT_CAP_DEFAULT;  // 不再区分 default/max，统一门
var OUTPUT_CAP_FETCH = 8000;     // web fetch text extraction limit (fetch 专用)
var OUTPUT_CAP_FETCH_ERR = 500;  // web fetch error message limit (fetch 专用)
var FILE_LINE_WARN = 1500;       // warn AI when edited/created file exceeds this threshold

// ---- 文件行数警告：写操作成功后检查文件行数，超限追加提醒 ----
async function _checkFileSizeWarn(result, filePath) {
    if (!result || result.indexOf('Error') === 0) return result;
    try {
        var bridge = getBridge();
        if (!bridge) return result;
        var content;
        if (bridge.ai && bridge.ai.read_file) {
            content = await bridge.ai.read_file({ path: filePath, start_line: 1, end_line: 99999 });
        } else {
            content = await bridge.fs.read(filePath);
        }
        if (typeof content === 'string') {
            var lineCount = content.split('\n').length;
            if (lineCount > FILE_LINE_WARN) {
                result += '\n\n\u26a0\ufe0f FILE SIZE WARNING: This file now has ' + lineCount + ' lines (project limit: ' + FILE_LINE_WARN + '). Suggest splitting into smaller modules.';
            }
        }
    } catch (_) { }
    // ★ 自动语法检查：每次写入后静默运行，结果拼接在返回字符串末尾
    if (typeof _autoSyntaxCheck === 'function') {
        try {
            var _syntaxResult = await _autoSyntaxCheck(filePath);
            if (_syntaxResult) result += _syntaxResult;
        } catch (_) { }
    }
    return result;
}

// ---- \n escape corruption detection: if match failed and find contains literal \n, suggest \x0a workaround ----
function _maybeHintBackslashN(result, edits) {
    if (!result || result.indexOf('match failed') === -1) return result;
    if (!edits || edits.length === 0) return result;
    for (var i = 0; i < edits.length; i++) {
        if (edits[i].find && edits[i].find.indexOf('\\n') !== -1) {
            return result + '\n\n\u{d83d}\u{dca1} HINT: Your find pattern contains literal \\n (backslash-n). edit_file may have corrupted it to an actual newline, causing the match to fail. Retry with \\x0a (hex escape for newline) instead — \\x0a passes through the tool uncorrupted.';
        }
    }
    return result;
}

// ============================================================
// 工具定义（OpenAI function calling format）
// ============================================================

var _RFCKB_D = typeof ContentGateway !== "undefined" ? Math.round(ContentGateway.CTX_CAP_CHARS / 1024) : 50;
var TOOL_DEFINITIONS = [
    {
        type: 'function',
        function: {
            name: 'read_file',
            description: 'Read file contents. Returns up to ~' + _RFCKB_D + 'KB per call. Use start_line/end_line for pagination. Returns pagination header [paginated X-Y of Z lines]. Pass sha256 to read a historical version from timeline (from edit_file return [sha256:...] or timeline_versions sha=...).',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    start_line: { type: 'number', description: 'Start line number (1-based, default 1)' },
                    end_line: { type: 'number', description: 'End line number (inclusive, default start+3000)' },
                    sha256: { type: 'string', description: 'Optional SHA256 hash to read a historical version from timeline (from edit_file/write_file/create_file return values [sha256:...], or blob_hash from timeline_versions output)' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'edit_file',
            description: 'Edit a file with one or more search-and-replace operations. All edits applied atomically (all succeed or none). 3-tier whitespace-tolerant matching. No confirmation needed. Single IPC to main process.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    edits: {
                        type: 'array',
                        description: 'Array of edit operations, applied in order',
                        items: {
                            type: 'object',
                            properties: {
                                find: { type: 'string', description: 'Exact text to find (unique substring in the file)' },
                                replace: { type: 'string', description: 'Text to replace with' },
                                replace_all: { type: 'boolean', description: 'Replace all occurrences (default: false, first only)' }
                            },
                            required: ['find', 'replace']
                        }
                    }
                },
                required: ['path', 'edits']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'search_text',
            description: 'Regex search across workspace files. 10x faster than shell. Supports | for OR. Pass sha256 for historical blob search. For literal-only search, use search_content.',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Search pattern (regex supported)' },
                    path: { type: 'string', description: 'Directory to search in. Absolute or project-relative (optional)' },
                    max_results: { type: 'number', description: 'Max results to return (default 30)' },
                    sha256: { type: 'string', description: 'Optional: SHA256 blob_hash from timeline (edit_file return value or timeline_versions output) — searches inside that historical version instead of disk' }
                },
                required: ['query']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'search_content',
            description: 'Multi-keyword OR search. Case-insensitive by default. Keywords MUST be JSON array ["foo","bar"]. 10x faster than shell. Pass sha256 for historical blob search.',
            parameters: {
                type: 'object',
                properties: {
                    keywords: { type: 'array', items: { type: 'string' }, description: 'Array of literal keywords to search for (OR-combined)' },
                    path: { type: 'string', description: 'Directory to search in. Absolute or project-relative (optional)' },
                    max_results: { type: 'number', description: 'Max results to return (default 30)' },
                    case_sensitive: { type: 'boolean', description: 'Enable case-sensitive matching (default false = case-insensitive)' },
                    sha256: { type: 'string', description: 'Optional: SHA256 blob_hash from timeline — searches inside that historical version instead of disk' }
                },
                required: ['keywords']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'list_files',
            description: 'List files in a directory. Flat or recursive. 200-item cap for recursive. Memory-safe, 10x faster than shell.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo)' },
                    recursive: { type: 'boolean', description: 'List recursively (default false)' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_vision_context',
            description: 'Get the current qqq Vision scope: which project folders AI can see, and their top-level structure',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'create_file',
            description: 'Create a new file with given content. Auto-creates parent directories. Fails if file already exists (use edit_file to modify). Single IPC. TEMP FILES MUST GO TO {project_root}/_qqq/tmp/ (auto-rotated; not for durable artifacts).',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    content: { type: 'string', description: 'File content to write' }
                },
                required: ['path', 'content']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'run_command',
            description: 'Run a shell command. Returns stdout+stderr. Returns control after `timeout` seconds (default 120): if the command is still running it keeps running in the BACKGROUND and you get job_id + log path + output tail — that is NOT a failure and you must NOT rerun it; use run_status / run_kill. timeout: 0 = wait until it exits (hard cap 2h, stall 15min). The user watches every command live, so `purpose` (why it runs) and `etaSec` (how long) are part of the call, not optional decoration. Prefer search_text/search_content/find_files for code search. Use fetch_webpage for web content. SSH: base64 auto-escape, write commands naturally.',
            parameters: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: 'Command to execute. When ssh is set, write as if running directly on the remote host — do NOT add ssh/quoting wrappers yourself.' },
                    purpose: { type: 'string', description: 'One short sentence in the SAME language as your reply: WHY this command runs and what it is doing. It is shown live next to the running command, so the user never has to guess what the box is doing. Write it for a human (e.g. "跑一遍语法检查，确认刚才改的文件没编译错"), not a log line — no path dumps, no restating the flags.' },
                    etaSec: { type: 'number', description: 'Rough expected runtime in seconds — an honest estimate (5 for ls, 30 for a test run, 300 for a build). Shown as "预计 ~30s" and the UI says so itself if it overruns. Omit only when you truly cannot guess.' },
                    cwd: { type: 'string', description: 'Working directory (optional). When ssh is set, applied on remote host.' },
                    timeout: { type: 'number', description: 'Seconds to keep this tool call open before the process is parked in the background (default 120). 0 = wait until it exits. Declare more (600~1800) only for known-long work (builds / installs); leave default for unknown or hang-prone commands.' },
                    ssh: { type: 'string', description: 'Optional: SSH destination in user@host or user@host:port format. When set, the command runs on this remote host via SSH with automatic base64 escaping (zero quoting hell). Example: "user@server-host" or "user@server-host:port"' },
                    sshJump: { type: 'string', description: 'Optional: SSH jump host (ProxyJump) when the target is behind a bastion. Example: "user@bastion-host". Only meaningful when ssh is also set.' },
                    reason: { type: 'string', description: 'Optional: briefly explain why dedicated tools (search_text/search_content/find_files) cannot do this job. Used only for audit logging.' }
                },
                required: ['command', 'purpose']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'run_status',
            description: 'Check a background job started by run_command (parked command). Returns running/exited state, elapsed and silent time, log path, and the tail of stdout/stderr. Never blocks. job_id="*" lists all jobs.',
            parameters: {
                type: 'object',
                properties: {
                    job_id: { type: 'string', description: 'job_id returned by run_command, or "*" to list all background jobs' }
                },
                required: ['job_id']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'run_kill',
            description: 'Kill a background job (tree kill) and report whether it really died. Use when the command is no longer needed or is clearly hung.',
            parameters: {
                type: 'object',
                properties: {
                    job_id: { type: 'string', description: 'job_id returned by run_command' }
                },
                required: ['job_id']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'schedule_at',
            description: 'Register a due-time reminder instead of waiting. Use this whenever you would otherwise write a script that sleeps ("retry in 4 minutes", "check again after the merge window", "poll the server every 3 hours"). Returns immediately and the process does not wait. At the due time the user gets a notice and the item appears in schedule_list. It never executes a command by itself — you act on it in a later turn, so end this turn instead of sleeping.',
            parameters: {
                type: 'object',
                properties: {
                    when: { type: 'string', description: 'When it becomes due: "+90s" / "+10m" / "+2h" / "+1d", a local time like "2026-12-11 12:13", or ISO 8601.' },
                    title: { type: 'string', description: 'One line: what is due (imperative, e.g. "复核 PR #35 是否已合并").' },
                    note: { type: 'string', description: 'Optional context to remember at due time (why it is due, what to check first).' }
                },
                required: ['when', 'title']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'schedule_list',
            description: 'List registered due-time reminders (overdue first). Use it at the start of a turn to see whether something you scheduled earlier is due now.',
            parameters: {
                type: 'object',
                properties: {
                    include_done: { type: 'boolean', description: 'Also list finished/cancelled items (default false).' }
                },
                required: []
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'schedule_cancel',
            description: 'Cancel a due-time reminder by id (get ids from schedule_list).',
            parameters: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Reminder id from schedule_list.' }
                },
                required: ['id']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'delete_file',
            description: 'Delete a file. Fails if file does not exist (safe — won\'t silently succeed on typos). Single IPC.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'find_files',
            description: 'Find files by glob pattern (*.js, config/*.json). 10x faster than shell. Default 50 max.',
            parameters: {
                type: 'object',
                properties: {
                    pattern: { type: 'string', description: 'Glob pattern to match filenames' },
                    path: { type: 'string', description: 'Directory to search in. Absolute or project-relative (optional)' },
                    max_results: { type: 'number', description: 'Max results (default 50)' }
                },
                required: ['pattern']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'fetch_webpage',
            description: 'Fetch URL text via US proxy (bypasses GFW). 15s timeout. Strips HTML.',
            parameters: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: 'URL to fetch' }
                },
                required: ['url']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_diagnostics',
            description: 'Syntax check (JS/PY/JSON). Returns OK or ERROR. Pass sha256 for historical blob check.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative. Also used to infer file extension for historical checks' },
                    sha256: { type: 'string', description: 'Optional: SHA256 blob_hash from timeline — checks syntax of that historical version instead of disk' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'write_file',
            description: 'Overwrite an existing file with new content. Creates parent directories if needed. Unlike edit_file, this replaces the ENTIRE file content. TEMP FILES MUST GO TO {project_root}/_qqq/tmp/ (auto-rotated; not for durable artifacts).',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    content: { type: 'string', description: 'New file content' }
                },
                required: ['path', 'content']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'generate_image',
            description: '🔴 ONLY tool for image gen/editing. ★ MUST-DISPLAY: after the cloud returns image path(s), you MUST print EVERY returned image in your chat reply via Markdown ![](file:///abs/path.png) (full file:/// URL prefix) — never omit, never bare-path only. Only exception: user explicitly says do NOT print. Generate or edit images via cloud AI. 🚫 NEVER write Python/PIL/opencv scripts for image tasks — this tool IS the only way. Styles: photorealistic/illustration/3D/anime/watercolor/chinese-trad/minimalist/e-commerce/nature. 4K only for text-to-image; text-to-image and editing custom "W*H" up to ~6.55Mpx (2560*2560, any aspect up to 8:1; larger edits keep input ratio). Transparent background ("透明背景" / "transparent background") works for text-to-image; to remove the background of an existing image use remove_background (generate_image editing often paints a fake checkerboard instead of real alpha).',
            parameters: {
                type: 'object',
                properties: {
                    prompt: { type: 'string', description: 'Image description (text-to-image) or editing instruction (image editing). Natural language, Chinese or English.' },
                    images: { type: 'array', items: { type: 'string' }, description: 'Reference image paths. Absolute or project-relative. For image editing: the image(s) to edit. Omit for pure text-to-image.' },
                    style: { type: 'string', description: 'Style tag (text-to-image only): photorealistic/illustration/3D/anime/watercolor/chinese-trad/minimalist/e-commerce/nature' },
                    size: { type: 'string', description: 'Image size: "1K"=1024*1024, "2K"=2048*2048 (default), "4K"=4096*4096, or custom "W*H". 4K only for text-to-image; custom "W*H" area ≤6.55Mpx (2560*2560; e.g. 3000*2000, 4096*1024) for both text-to-image and editing; larger edit sizes keep input ratio.' },
                    n: { type: 'number', description: 'Number of images to generate (1-4, default 1)' },
                    out_dir: { type: 'string', description: 'Output directory. Absolute or project-relative. Default: {project_root}/_qqq/genera/ — omit this param unless you need a custom location' }
                },
                required: ['prompt']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'analyze_image',
            description: '🔴 ONLY tool for image analysis. Describe, locate objects (norm-1000 bbox), or answer questions. 🚫 NEVER write Python/PIL/opencv for image analysis — this is THE only way. MIME validated (PNG/JPEG/GIF/WebP). Person identity already in vision context — only call for extra details.',
            parameters: {
                type: 'object',
                properties: {
                    image: { type: 'string', description: 'Path to image. Absolute or project-relative' },
                    action: { type: 'string', description: 'Analysis action: "describe" (structured content analysis), "locate" (find objects + return norm-1000 bbox + confidence), "ask" (free-form question with optional coordinate annotations)' },
                    detail: { type: 'string', description: 'For action=describe: "brief" (1 sentence), "standard" (paragraph), "detailed" (full structured analysis with colors/lighting/style)' },
                    targets: { type: 'string', description: 'For action=locate: comma-separated object names to find, e.g. "frog,lotus,leaf". Returns norm-1000 boxes with confidence scores.' },
                    question: { type: 'string', description: 'For action=ask: the question to ask about the image' }
                },
                required: ['image', 'action']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'remove_background',
            description: '🔴 ONLY tool for background removal. ★ MUST-DISPLAY: after the cloud returns the transparent PNG path, you MUST print it in your chat reply via Markdown ![](file:///abs/path.png) (full file:/// URL prefix). Only exception: user explicitly says do NOT print. Remove background → RGBA transparent PNG. 🚫 NEVER write Python/PIL/opencv/oss2 for background removal — this is THE only way. Auto-routes standard/HD by image size.',
            parameters: {
                type: 'object',
                properties: {
                    image: { type: 'string', description: 'Path to image. Absolute or project-relative' },
                    quality: { type: 'string', enum: ['auto', 'standard', 'hd'], description: 'auto=auto-detect based on image size, standard=fast (≤2000px), hd=high quality (≤10000px). Default: auto' }
                },
                required: ['image']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'search_web',
            description: 'Web search (local engine, bing+yandex, no VPN needed). Returns up to 20 results (title+URL+snippet). Follow with fetch_webpage for full content.',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Search query in natural language. Keep it concise and keyword-rich. Examples: "python asyncio gather vs wait", "react 19 new features 2025", "golang generics tutorial"' }
                },
                required: ['query']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'timeline_versions',
            description: 'List all tracked versions of a file from the project timeline (_qqq/timeline). Returns file_seq, blob_hash, timestamp, +/-lines, source, trace (quest/floor/house/room), and quality tags for each version. Uses 235 cascade: L2 heuristic tags (🏁 final / ⚠️ mid-edit) always shown; L3 syntax check (✅ clean / ⚠️ error) on-demand via check_syntax=true; L5 best-clean-version recommendation in footer. Ordered oldest→newest. Filter by floor_num to scope to one floor.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    floor_num: { type: 'number', description: 'Optional: filter to only show versions from a specific floor number (e.g. 5 to see only floor 5 changes)' },
                    check_syntax: { type: 'boolean', description: 'Optional: run syntax check on final + recent versions (JS/JSON only). Results cached forever by blob_hash. Default false (heuristic-only, instant).' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'revert_file',
            description: 'Revert a file to a historical version from the project timeline. Single call: looks up the blob by file_seq, restores content atomically, and records the revert as a new version. Returns syntax status of restored version + count of later versions + best-clean-version hint (L5 recommendation cascade). Syntax issues never block — AI should fix afterwards. Use timeline_versions first to pick the right file_seq.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    file_seq: { type: 'number', description: 'Version number to revert to (from timeline_versions output)' }
                },
                required: ['path', 'file_seq']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'diff_versions',
            description: 'Compute a unified diff between two historical versions of a file (or one version vs current disk). Returns standard unified diff format with @@ headers + L3 syntax preamble showing quality of both sides. Use timeline_versions first to find file_seq numbers, then diff any pair. If to_seq is omitted, compares from_seq against current disk content.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path. Absolute or project-relative (/server-app/foo.js)' },
                    from_seq: { type: 'number', description: 'Older version number (from timeline_versions output)' },
                    to_seq: { type: 'number', description: 'Newer version number (optional, defaults to current disk content)' }
                },
                required: ['path', 'from_seq']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'run_task',
            description: 'Run the ONE client built-in task that has a native, deterministic implementation: install_everything (Windows; instant file-search tool — fixed version + SHA-256 verify + atomic unpack + install-location ladder that never drops to the system drive when qd lives elsewhere + desktop shortcuts in every real desktop folder; reuses an existing install instead of adding a second copy, and reports PID + path when files are in use). ALWAYS use this instead of hand-rolling the same job with run_command or fetch_webpage. Every other maintenance job (cleaning the C drive, autostart, Spotlight/locate search, startup items) is NOT a shell task — do those yourself with run_command, following the recipes in the bundled system-tasks capability (the C-drive scanner must be called before any deletion is proposed). Returns human-readable result text.',
            parameters: {
                type: 'object',
                properties: {
                    task: { type: 'string', enum: ['install_everything'], description: 'Task id' }
                },
                required: ['task']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'eflow',
            description: 'E-Flow v2 — an OPTIONAL per-project document foundation that is injected into every round. ★ Blank-slate rule: a project starts with nothing; never run init/upgrade unless the user asks for it (they write files into the user repo and edit project.txt). When in doubt run op=status first and ask. op=status measures how many characters are injected per round plus the layer inventory (returns 0 / blank state when the project has not opted in); op=check runs the 10 machine gates (A injection surface / B size / C dead links & routes / D experience schema / E index sync / F rot / G secrets / H overrides / J cost & duplicates) and returns PASS or FAIL — a blank project always PASSes and is never judged; op=index rebuilds the L0 route table and iron-law projection from each doc header (WHEN/MUST) — never hand-edit that block; op=init scaffolds a new project (idempotent, never overwrites; link=false = skeleton only, do not touch project.txt); op=upgrade migrates a project that injects one huge doc into layered docs (mechanical part only — moving the laws into place is your job; keep-rules=true keeps the user own rule lines) — it REFUSES by default when the project already has its own rule lines (migrating such a project is HUMAN-ONLY: Settings → Advanced → E-Flow → Migrate; there is no force switch for you); op=detach removes ONLY the E-Flow rule line (the user own rules and notes stay byte-identical; purge=true renames the skeleton dir to an archive); op=global switches the INSTALLATION-WIDE takeover — only after the user explicitly asks qd to manage every project docs (the passphrase is a single message reading exactly "一切项目接入 E-Flow": that alone means op=global action=ask, nothing else); it never touches projects that already have their own rules. ★ The takeover is a TWO-STEP flow you must not shortcut: (1) action=ask returns a ready-made sentence in data.say — print it VERBATIM and stop, wait for the user; (2) after the user answers, call action=on (or off). You do NOT need the token: the real last user message is read by the client itself (session truth) plus a monotonic floor anchor, so forgetting a token is not a failure. The confirm field is ignored, and a 1 you write yourself in the same floor does not count. The ONLY accepted answer is the single character 1 — then it executes (writes the marked rule block into global.txt + flips the state file, both read back). Every other reply (ok / yes / sure / 确定 / a question / a topic change / silence) writes nothing: do not ask again, just wait. A pending request lives 30 minutes; asking again inside that window returns the SAME sentence (never a new one), so do not re-ask to refresh it. If the user replies 1, the panel may have ALREADY executed it before you were called (a system note in the conversation says so) — then do not repeat the sentence, just report the result. Never pass your own paraphrase as confirm, never assume consent. ALWAYS use this instead of hand-counting characters or hand-aligning route tables.',
            parameters: {
                type: 'object',
                properties: {
                    op: { type: 'string', enum: ['status', 'check', 'index', 'init', 'upgrade', 'detach', 'rotate', 'global'], description: 'Operation' },
                    action: { type: 'string', enum: ['status', 'ask', 'on', 'off', 'repair'], description: 'global: status = report; ask = get the confirmation sentence (print data.say verbatim, then stop); on/off = actually flip it (no token needed — the real user reply is read by the client itself); repair = rewrite the global.txt rule block when the state is on but the block is missing' },
                    token: { type: 'string', description: 'global on/off: OPTIONAL hint returned by action=ask. Not required — omitting it never blocks the confirmation' },
                    confirm: { type: 'string', description: 'global on/off: DEPRECATED / ignored — the client reads the real last user message itself. Only the single character 1 counts; anything else writes nothing' },
                    root: { type: 'string', description: 'Project root (absolute). Omit = current project' },
                    dry: { type: 'boolean', description: 'Plan only, change nothing' },
                    apply: { type: 'boolean', description: 'rotate: actually archive + rebuild (default = report only)' },
                    name: { type: 'string', description: 'init/upgrade: project display name' },
                    days: { type: 'number', description: 'rotate: archive drafts older than N days (default 30)' },
                    link: { type: 'boolean', description: 'init: false = skeleton only, leave project.txt untouched' },
                    keepRules: { type: 'boolean', description: 'upgrade: true = keep the user existing rule lines injecting (do not demote them)' },
                    purge: { type: 'boolean', description: 'detach: true = also rename the skeleton dir to an archive (never deletes)' }
                },
                required: ['op']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'sys_python',
            description: 'Check, set up, or remove the system Python interpreter (one-time setup, no maintenance). "check" = read the current state (mode: ours = qqqide built-in Python is the .py interpreter / other / none, plus the current target). "apply" = make the built-in Python the system interpreter — double-clicking any .py runs it with the built-in Python (output window stays open after the run), and `python` in newly opened terminals resolves to it; when another interpreter is already configured a confirmation dialog appears first (a system authorization prompt may also appear). On new Windows versions that protect file associations, apply may end with a one-time manual pick in a system dialog — the tool opens that dialog and returns instructions; the pick is permanent. "remove" = uninstall (only when mode=ours): clears the qqqide entries so the system goes back to a blank state — a plain cleanup, it does NOT restore any previous interpreter; a confirmation dialog appears first. Only call apply/remove when the user asks for it or confirms after your suggestion. If the installation is moved later, run apply once more to refresh. Windows and macOS.',
            parameters: {
                type: 'object',
                properties: {
                    action: { type: 'string', enum: ['check', 'apply', 'remove'], description: 'check = read current state; apply = set the built-in Python as the system interpreter (user confirmation may be required); remove = uninstall and clean the system back to a blank state (only when the built-in Python is currently active; user confirmation may be required)' }
                },
                required: ['action']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'sys_node',
            description: 'Check, set up, or remove the system Node interpreter (one-time setup, no maintenance). "check" = read the current state (mode: ours = qqqide built-in Node is the .js interpreter / other / none, plus the current target). "apply" = make the built-in Node (the same engine the IDE runs on) the system interpreter — double-clicking any .js runs it with the built-in Node (Windows shows a cmd window with the output that stays open after the run), and `node` in newly opened terminals resolves to it; when another handler is already configured a confirmation dialog appears first. On new Windows versions that protect file associations (.js on Windows 11 25H2), apply may end with a one-time manual pick in a system dialog — the tool opens that dialog and returns instructions; the pick is permanent. "remove" = uninstall (only when mode=ours): clears the qqqide entries so the system goes back to a blank state — a plain cleanup, it does NOT restore any previous handler; a confirmation dialog appears first. Only call apply/remove when the user asks for it or confirms after your suggestion. If the installation is moved later, run apply once more to refresh. Windows and macOS.',
            parameters: {
                type: 'object',
                properties: {
                    action: { type: 'string', enum: ['check', 'apply', 'remove'], description: 'check = read current state; apply = set the built-in Node as the system interpreter (user confirmation may be required); remove = uninstall and clean the system back to a blank state (only when the built-in Node is currently active; user confirmation may be required)' }
                },
                required: ['action']
            }
        }
    }
];

// ============================================================
// 工具分类（用于并行执行调度）
// ============================================================

var TOOL_CATEGORY = {
    read_file: 'READ', search_text: 'READ', search_content: 'READ', list_files: 'READ',
    find_files: 'READ', get_vision_context: 'READ', fetch_webpage: 'READ',
    get_diagnostics: 'READ', timeline_versions: 'READ',
    edit_file: 'WRITE', create_file: 'WRITE', delete_file: 'WRITE', write_file: 'WRITE',
    revert_file: 'WRITE',
    diff_versions: 'READ',
    run_command: 'EFFECT', run_status: 'EFFECT', run_kill: 'EFFECT', run_task: 'EFFECT', eflow: 'EFFECT',
    schedule_at: 'EFFECT', schedule_cancel: 'EFFECT', schedule_list: 'READ',
    generate_image: 'EFFECT', analyze_image: 'EFFECT', remove_background: 'EFFECT', search_web: 'EFFECT',
    sys_python: 'EFFECT',
    sys_node: 'EFFECT'
};

// ============================================================
// 资产落盘（唯一下载入口）
// ============================================================
// 为什么不再 spawn curl：curl 在 Win7 及更早系统上根本不存在（Win10 1803 才内置），
// 而 Image/去背/网页兑底都靠它 —— 于是「工具不存在」被上层硬生生读成「URL 可能过期了」，
// 排查方向完全错。壳层自带传输能力 100% 存在，所以一律走 bridge.download.toFile。
// 契约：返回结构化结果，失败必须带具体原因（http / empty-body / timeout / net / write / tool-missing），
// 禁在调用点合并成一句猜测。
async function _dlToFile(bridge, url, fpath, opts) {
    var o = opts || {};
    if (!bridge || !bridge.download || typeof bridge.download.toFile !== 'function') {
        return { ok: false, code: 'tool-missing', status: 0, message: '壳层下载通道未注册（bridge.download.toFile 不存在）', bytes: 0 };
    }
    try {
        var r = await bridge.download.toFile({
            url: url,
            path: fpath,
            timeoutMs: o.timeoutMs || 60000,
            maxBytes: o.maxBytes || 0
        });
        return r || { ok: false, code: 'net', status: 0, message: 'no result', bytes: 0 };
    } catch (e) {
        return { ok: false, code: 'net', status: 0, message: String((e && e.message) || e), bytes: 0 };
    }
}

// 失败归因 → 人话（每条都告诉调用方下一步该往哪儿看，禁「可能过期」这种猜测）
function _dlFailText(r) {
    var c = (r && r.code) || 'net';
    var m = (r && r.message) || '';
    var st = (r && r.status) || 0;
    if (c === 'tool-missing') return '下载通道不可用（壳层未注册）——这是内部错误，不是网络问题';
    if (c === 'http') return '服务器回 ' + (st ? 'HTTP ' + st : '空响应') + (m ? '（' + m + '）' : '') + '——链接可能过期或已被删除';
    if (c === 'empty-body') return '服务器回了 ' + (st ? 'HTTP ' + st : '响应') + ' 但内容为空——产物未生成或链接指向空对象';
    if (c === 'timeout') return '下载超时' + (m ? '（' + m + '）' : '') + '——网络慢或产物过大，不是链接过期';
    if (c === 'too-large') return '产物超过体积上限' + (m ? '（' + m + '）' : '');
    if (c === 'write') return '落盘失败' + (m ? '（' + m + '）' : '') + '——目录不可写或路径非法';
    if (c === 'bad-url') return '下载链接非法' + (m ? '（' + m + '）' : '');
    return '网络错误' + (m ? '（' + m + '）' : '') + '——连不上或连接被中断，不是链接过期';
}

// ---- getTools 兜底 ----
function getTools() {
    if (typeof TOOL_DEFINITIONS === 'undefined' || !Array.isArray(TOOL_DEFINITIONS)) {
        if (typeof console !== 'undefined') console.warn('[tools] TOOL_DEFINITIONS not ready, returning empty');
        return [];
    }
    return TOOL_DEFINITIONS;
}
