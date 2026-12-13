local utils = require("utils")
local luaToolsHelper = require("luatools_helper")

local RPC = {}

local HOME = os.getenv("HOME") or "/home/reone"
local STM_PATH = HOME .. "/.local/bin/stm"

local CACHE_DIR = HOME .. "/.cache/stm-m"
local WORKER_PATH = CACHE_DIR .. "/version-checker.sh"
local PID_PATH = CACHE_DIR .. "/version-checker.pid"
local VERSION_PATH = CACHE_DIR .. "/latest-version"
local STATUS_PATH = CACHE_DIR .. "/status"
local CHECKED_AT_PATH = CACHE_DIR .. "/checked-at"
local ERROR_PATH = CACHE_DIR .. "/last-error"
local LOG_PATH = CACHE_DIR .. "/worker.log"
local HUBCAP_KEY_PATH = CACHE_DIR .. "/hubcap-api-key"
local HUBCAP_STATS_PATH = CACHE_DIR .. "/hubcap-user-stats.json"
local LUATOOLS_PID_PATH = CACHE_DIR .. "/luatools-auth.pid"
local LUATOOLS_LOG_PATH = CACHE_DIR .. "/luatools-auth.log"

local VERSION_URL = "https://gitlab.com/stmproject/stm/-/raw/master/manifest.json"

local function shell_quote(value)
    return "'" .. tostring(value):gsub("'", "'\\''") .. "'"
end

local function read_file(path)
    local file = io.open(path, "r")
    if not file then return nil end
    local content = file:read("*a")
    file:close()
    if not content then return nil end
    return content:match("^%s*(.-)%s*$")
end

local function strip_ansi(text)
    if not text then return "" end
    text = text:gsub("\27%[[0-9;?]*[ -/]*[@-~]", "")
    text = text:gsub("\27%].-\7", "")
    return text
end

local function ascii_format(text)
    local replacements = {
        ["╭"] = "+", ["╮"] = "+", ["╰"] = "+", ["╯"] = "+",
        ["├"] = "+", ["┤"] = "+", ["┬"] = "+", ["┴"] = "+",
        ["┼"] = "+", ["─"] = "-", ["━"] = "-", ["═"] = "=",
        ["│"] = "|", ["┃"] = "|", ["┆"] = "|", ["┊"] = "|",
        ["●"] = "*", ["✓"] = "[OK]", ["✔"] = "[OK]",
        ["✗"] = "[FAIL]", ["✘"] = "[FAIL]",
    }
    for char, replacement in pairs(replacements) do
        text = text:gsub(char, replacement)
    end
    return text
end

local function execute_stm(arguments)
    local command = "LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 NO_COLOR=1 TERM=dumb "
        .. shell_quote(STM_PATH) .. " " .. arguments .. " 2>&1"
    local output, exit_status = utils.exec(command)
    output = ascii_format(strip_ansi(tostring(output or "")))
    return output, exit_status
end

-- Execute a command with individually quoted arguments. Never concatenate
-- user-entered values into shell syntax.
local function execute_stm_args(args)
    local quoted = {}
    for i, arg in ipairs(args) do quoted[i] = shell_quote(arg) end
    return execute_stm(table.concat(quoted, " "))
end

local function lua_tools_helper_command(helper, arguments)
    local launcher = "/usr/bin/steam-runtime-launch-client"
    local _, launcher_status = utils.exec("test -x " .. shell_quote(launcher))
    if launcher_status == 0 then
        return shell_quote(launcher) .. " --alongside-steam -- " .. shell_quote(helper) .. " " .. arguments
    end
    return shell_quote(helper) .. " " .. arguments
end

function RPC.getVersion()
    local output, exit_status = execute_stm("version")
    return { ok = exit_status == 0, output = output }
end

function RPC.updateSTM()
    local output, exit_status = execute_stm("system update")
    local version = RPC.getVersion()
    return { ok = exit_status == 0, output = output, version = version.output }
end

function RPC.getStatus()
    local output, exit_status = execute_stm("system doctor --status")
    return { ok = exit_status == 0, output = output .. "\n\nExit status: " .. tostring(exit_status) }
end

function RPC.getLogs()
    local output, exit_status = execute_stm("report --logs")
    return { ok = exit_status == 0, output = output }
end

function RPC.generateReport()
    local output, exit_status = execute_stm("report")
    return { ok = exit_status == 0, output = output }
end

-- `stm config get` masks credentials itself. Do not attempt to retrieve
-- secret values for the frontend.
function RPC.getSettings()
    local output, exit_status = execute_stm("config get")
    return {
        ok = exit_status == 0,
        output = output,
        steam_key_status = "Not exposed by STM config get",
    }
end

local allowed_settings = {
    steam_api_key = { kind = "secret" },
    hubcap_key = { kind = "secret" },
    ryuu_key = { kind = "secret" },
    metadata_priority = { kind = "choice", values = { hubcap = true, luatools = true, ryuu = true } },
    hubcap_budget_mode = { kind = "choice", values = { ["local"] = true, hybrid = true, server = true } },
    fixes_enabled = { kind = "toggle" },
}

function RPC.saveSetting(key, value)
    key = tostring(key or ""):lower()
    value = tostring(value or ""):match("^%s*(.-)%s*$")
    local spec = allowed_settings[key]
    if not spec then return { ok = false, output = "Unsupported setting." } end

    if spec.kind == "secret" then
        if value == "" then return { ok = false, output = "Enter a value before saving." } end
    elseif spec.kind == "choice" then
        if not spec.values[value] then return { ok = false, output = "Invalid value for " .. key .. "." } end
    elseif spec.kind == "toggle" then
        if value ~= "on" and value ~= "off" then return { ok = false, output = "Value must be on or off." } end
    end

    local output, exit_status
    if key == "steam_api_key" then
        -- Steam's achievement API key has a dedicated STM command; it is not
        -- managed by `stm config set`.
        output, exit_status = execute_stm_args({ "game", "achievements", "set-key", value })
    else
        output, exit_status = execute_stm_args({ "config", "set", key, value })
    end
    -- Keep a private copy of the Hubcap key for its user-stats endpoint.
    -- STM does not expose the full key through `stm config get`.
    if key == "hubcap_key" and exit_status == 0 then
        -- Do not let stats from the previous key appear while the new key is
        -- being checked or if the replacement key is invalid.
        utils.exec("rm -f " .. shell_quote(HUBCAP_STATS_PATH))
        local _, cache_status = utils.exec(
            "umask 077; mkdir -p " .. shell_quote(CACHE_DIR)
            .. " && printf %s " .. shell_quote(value)
            .. " > " .. shell_quote(HUBCAP_KEY_PATH)
            .. " && chmod 600 " .. shell_quote(HUBCAP_KEY_PATH)
        )
        if cache_status ~= 0 then
            return { ok = false, output = "Hubcap key was saved in STM, but STM-M could not store its private stats credential cache." }
        end
    end
    -- Never return command output for a credential operation.
    if spec.kind == "secret" then
        return {
            ok = exit_status == 0,
            output = exit_status == 0 and "Credential saved successfully." or "Could not save credential. Check STM permissions and logs.",
        }
    end
    return { ok = exit_status == 0, output = output }
end

function RPC.unsetSetting(key)
    key = tostring(key or ""):lower()
    local spec = allowed_settings[key]
    if not spec or spec.kind ~= "secret" or key == "steam_api_key" then
        return { ok = false, output = "STM does not provide a supported Steam achievement key removal command here." }
    end
    local _, exit_status = execute_stm_args({ "config", "unset", key })
    if key == "hubcap_key" and exit_status == 0 then
        utils.exec("rm -f " .. shell_quote(HUBCAP_KEY_PATH) .. " " .. shell_quote(HUBCAP_STATS_PATH))
    end
    return {
        ok = exit_status == 0,
        output = exit_status == 0 and "Credential removed." or "Could not remove credential. Check STM permissions and logs.",
    }
end


-- Hubcap's stats endpoint returns key expiry and daily usage. The API key is
-- read only from STM-M's mode-600 cache file and is never sent to the frontend.
function RPC.getHubcapStats()
    local key = read_file(HUBCAP_KEY_PATH)
    if not key or key == "" then
        return { ok = false, output = "Hubcap key is not available in STM-M's private stats cache. Save the key again to enable stats." }
    end

    -- Keep this request self-contained: do not depend on Python being installed
    -- just to validate the response. The frontend parses the JSON before using it.
    -- Millennium's backend can run inside Steam Linux Runtime, where host
    -- executables such as /usr/bin/curl may not be visible. Use the same
    -- host-bridge mechanism as the background version checker.
    local launch_client = "/usr/bin/steam-runtime-launch-client"
    local curl_path = "/usr/bin/curl"
    local command = shell_quote(launch_client) .. " --alongside-steam -- "
        .. shell_quote(curl_path)
        .. " --fail --silent --show-error --location --connect-timeout 10 --max-time 20 "
        .. "-H " .. shell_quote("Authorization: Bearer " .. key) .. " "
        .. shell_quote("https://hubcapmanifest.com/api/v1/user/stats") .. " 2>&1"
    local output, exit_status = utils.exec(command)
    output = tostring(output or "")

    if exit_status ~= 0 then
        local cached = read_file(HUBCAP_STATS_PATH)
        if cached and cached ~= "" then
            return { ok = true, stale = true, output = cached }
        end
        -- Preserve the useful curl diagnostic (HTTP errors, DNS, TLS, timeout)
        -- without ever including the API key in the message.
        local detail = output:match("^%s*(.-)%s*$")
        if not detail or detail == "" then detail = "curl exited with status " .. tostring(exit_status) end
        return { ok = false, output = "Hubcap stats request failed: " .. detail }
    end

    -- A successful curl exit should contain the JSON document. Avoid storing
    -- empty/error text as a valid stats response; JSON.parse runs in the UI.
    if not output:match("^%s*{") then
        local cached = read_file(HUBCAP_STATS_PATH)
        if cached and cached ~= "" then
            return { ok = true, stale = true, output = cached }
        end
        return { ok = false, output = "Hubcap returned a non-JSON stats response: " .. output:sub(1, 300) }
    end

    local _, cache_status = utils.exec("umask 077; mkdir -p " .. shell_quote(CACHE_DIR)
        .. " && printf %s " .. shell_quote(output) .. " > " .. shell_quote(HUBCAP_STATS_PATH)
        .. " && chmod 600 " .. shell_quote(HUBCAP_STATS_PATH))
    return { ok = true, stale = false, output = output, cache_ok = cache_status == 0 }
end

function RPC.startLatestVersionChecker()
    local worker_script = [=[
#!/bin/sh
CACHE_DIR=__CACHE_DIR__
URL=__VERSION_URL__
LAUNCH_CLIENT=/usr/bin/steam-runtime-launch-client
HOST_CURL=/usr/bin/curl
HOST_PYTHON=/usr/bin/python3
mkdir -p "$CACHE_DIR" || exit 1
exec >> "$CACHE_DIR/worker.log" 2>&1
log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1"; }
set_error() {
    printf '%s\n' "$1" > "$CACHE_DIR/last-error"
    if [ -s "$CACHE_DIR/latest-version" ]; then printf 'stale\n' > "$CACHE_DIR/status"; else printf 'error\n' > "$CACHE_DIR/status"; fi
}
log "Version checker started."
if [ ! -x "$LAUNCH_CLIENT" ]; then set_error "Steam Runtime launcher not found: $LAUNCH_CLIENT"; log "ERROR: Steam Runtime launcher not found."; exit 1; fi
for executable in date sleep mkdir mv rm cat; do
    if ! command -v "$executable" >/dev/null 2>&1; then set_error "Missing worker utility: $executable"; log "ERROR: Missing worker utility: $executable"; exit 1; fi
done
while :; do
    JSON_FILE="$CACHE_DIR/manifest.tmp.$$"
    TMP_FILE="$CACHE_DIR/latest-version.tmp.$$"
    log "Checking latest STM version..."
    if "$LAUNCH_CLIENT" --alongside-steam -- "$HOST_CURL" --fail --silent --show-error --location --connect-timeout 15 --max-time 30 "$URL" -o "$JSON_FILE" \
       && "$LAUNCH_CLIENT" --alongside-steam -- "$HOST_PYTHON" -c 'import json,sys; v=json.load(open(sys.argv[1])).get("latest_stm_version"); print(v) if isinstance(v,str) and v else sys.exit(1)' "$JSON_FILE" > "$TMP_FILE" \
       && [ -s "$TMP_FILE" ]; then
        mv "$TMP_FILE" "$CACHE_DIR/latest-version"
        printf 'success\n' > "$CACHE_DIR/status"
        date +%s > "$CACHE_DIR/checked-at"
        rm -f "$CACHE_DIR/last-error"
        log "Successfully fetched version: $(cat "$CACHE_DIR/latest-version")"
    else
        ERROR_MESSAGE="Version check failed at $(date '+%Y-%m-%d %H:%M:%S')"
        set_error "$ERROR_MESSAGE"
        log "$ERROR_MESSAGE"
    fi
    rm -f "$JSON_FILE" "$TMP_FILE"
    sleep 300
done
]=]
    worker_script = worker_script:gsub("__CACHE_DIR__", function() return shell_quote(CACHE_DIR) end)
    worker_script = worker_script:gsub("__VERSION_URL__", function() return shell_quote(VERSION_URL) end)

    local _, setup_status = utils.exec("mkdir -p " .. shell_quote(CACHE_DIR) .. " || exit 1")
    if setup_status ~= 0 then return { ok = false, error = "Could not create version checker cache directory." } end

    local old_pid = read_file(PID_PATH)
    if old_pid and old_pid:match("^%d+$") then
        utils.exec("kill -TERM -- -" .. old_pid .. " 2>/dev/null || kill -TERM " .. old_pid .. " 2>/dev/null")
    end
    utils.exec("rm -f " .. shell_quote(PID_PATH))

    local command = table.concat({
        "cat > " .. shell_quote(WORKER_PATH) .. " <<'STM_M_WORKER'",
        worker_script,
        "STM_M_WORKER",
        "chmod 700 " .. shell_quote(WORKER_PATH) .. " || exit 1",
        "setsid " .. shell_quote(WORKER_PATH) .. " </dev/null >/dev/null 2>&1 &",
        "pid=$!",
        "printf '%s\\n' \"$pid\" > " .. shell_quote(PID_PATH),
        "printf '%s\\n' \"$pid\"",
    }, "\n")
    local output, exit_status = utils.exec(command)
    local pid = tostring(output or ""):match("(%d+)")
    if exit_status ~= 0 or not pid then
        return { ok = false, error = "Could not start background version checker: " .. tostring(output) }
    end
    return { ok = true, pid = pid }
end

function RPC.stopLatestVersionChecker(pid)
    pid = tostring(pid or "")
    if not pid:match("^%d+$") then return end
    utils.exec("kill -TERM -- -" .. pid .. " 2>/dev/null || kill -TERM " .. pid .. " 2>/dev/null; rm -f " .. shell_quote(PID_PATH))
end

function RPC.getLatestVersion()
    local version = read_file(VERSION_PATH)
    local status = read_file(STATUS_PATH)
    local checked_at = read_file(CHECKED_AT_PATH)
    local last_error = read_file(ERROR_PATH)
    if not version or version == "" then
        return { ok = false, error = last_error or "No cached version yet. Background check is running.", status = status or "unknown", last_error = last_error }
    end
    return { ok = true, version = version, stale = status ~= "success", status = status or "unknown", checked_at = checked_at, last_error = last_error }
end


-- lua.tools authentication is handled by the bundled helper. The helper
-- writes the session directly into STM's state.json; tokens never pass
-- through Millennium config or the frontend.
function RPC.getLuaToolsStatus()
    local helper, helper_error = luaToolsHelper.ensure()
    if not helper then
        return { ok = false, output = helper_error or "Could not prepare lua.tools helper." }
    end
    local output, exit_status = utils.exec(lua_tools_helper_command(helper, "status") .. " 2>&1")
    output = tostring(output or ""):match("^%s*(.-)%s*$")
    return { ok = exit_status == 0, output = output }
end

function RPC.startLuaToolsLogin()
    local helper, helper_error = luaToolsHelper.ensure()
    if not helper then
        return { ok = false, output = helper_error or "Could not prepare lua.tools helper." }
    end

    local existing_pid = read_file(LUATOOLS_PID_PATH)
    if existing_pid and existing_pid:match("^%d+$") then
        local _, alive_status = utils.exec("kill -0 " .. existing_pid .. " 2>/dev/null")
        if alive_status == 0 then
            return { ok = false, output = "A lua.tools sign-in is already running." }
        end
    end

    local _, mkdir_status = utils.exec("umask 077; mkdir -p " .. shell_quote(CACHE_DIR))
    if mkdir_status ~= 0 then
        return { ok = false, output = "Could not create the lua.tools helper cache directory." }
    end

    local command = table.concat({
        "umask 077",
        "rm -f " .. shell_quote(LUATOOLS_PID_PATH),
        "setsid " .. lua_tools_helper_command(helper, "login") .. " >> " .. shell_quote(LUATOOLS_LOG_PATH) .. " 2>&1 </dev/null &",
        "pid=$!",
        "printf '%s\\n' \"$pid\" > " .. shell_quote(LUATOOLS_PID_PATH),
        "printf '%s\\n' \"$pid\"",
    }, "\n")
    local output, exit_status = utils.exec(command)
    local pid = tostring(output or ""):match("(%d+)")
    if exit_status ~= 0 or not pid then
        return { ok = false, output = "Could not start the lua.tools Discord sign-in helper." }
    end
    return { ok = true, output = "Discord sign-in started. Complete authentication in your browser." }
end

function RPC.connectLuaToolsCode(code)
    code = tostring(code or ""):upper():match("^%s*(.-)%s*$")
    if #code ~= 6 then
        return { ok = false, output = "Connect code must contain exactly six characters." }
    end
    local helper, helper_error = luaToolsHelper.ensure()
    if not helper then
        return { ok = false, output = helper_error or "Could not prepare lua.tools helper." }
    end
    local _, mkdir_status = utils.exec("umask 077; mkdir -p " .. shell_quote(CACHE_DIR))
    if mkdir_status ~= 0 then
        return { ok = false, output = "Could not create the lua.tools helper cache directory." }
    end

    -- Run redemption asynchronously so an HTTP timeout cannot block the
    -- Millennium backend callback. The six-character code is piped on stdin.
    local command = table.concat({
        "umask 077",
        "printf %s " .. shell_quote(code) .. " | setsid " .. lua_tools_helper_command(helper, "code")
            .. " >> " .. shell_quote(LUATOOLS_LOG_PATH) .. " 2>&1 &",
        "pid=$!",
        "printf '%s\\n' \"$pid\"",
    }, "\n")
    local output, exit_status = utils.exec(command)
    local pid = tostring(output or ""):match("(%d+)")
    if exit_status ~= 0 or not pid then
        return { ok = false, output = "Could not start lua.tools connect-code authentication." }
    end
    return { ok = true, output = "Connect code submitted. Waiting for lua.tools…" }
end

function RPC.logoutLuaTools()
    local helper, helper_error = luaToolsHelper.ensure()
    if not helper then
        return { ok = false, output = helper_error or "Could not prepare lua.tools helper." }
    end
    local output, exit_status = utils.exec(lua_tools_helper_command(helper, "logout") .. " 2>&1")
    utils.exec("rm -f " .. shell_quote(LUATOOLS_PID_PATH))
    if exit_status == 0 then
        return { ok = true, output = "lua.tools account disconnected." }
    end
    return { ok = false, output = tostring(output or "Could not disconnect lua.tools account.") }
end

return RPC
