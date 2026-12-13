local utils = require("utils")
local fs = require("fs")
local embedded = require("luatools_helper_data")

local Helper = {}

local HOME = os.getenv("HOME") or "."
local CACHE_HOME = os.getenv("XDG_CACHE_HOME")
if not CACHE_HOME or CACHE_HOME == "" or CACHE_HOME:sub(1, 1) ~= "/" then
    CACHE_HOME = HOME .. "/.cache"
end

local CACHE_DIR = CACHE_HOME .. "/stm-m"
local BIN_DIR = CACHE_DIR .. "/bin"
local BIN_PATH = BIN_DIR .. "/stm-m-luatools-auth"

local function shell_quote(value)
    return "'" .. tostring(value):gsub("'", "'\\''") .. "'"
end

local function host_command(command)
    local launcher = "/usr/bin/steam-runtime-launch-client"
    local _, launcher_status = utils.exec("test -x " .. shell_quote(launcher))
    if launcher_status == 0 then
        return shell_quote(launcher) .. " --alongside-steam -- " .. command
    end
    return command
end

function Helper.ensure()
    if jit and (jit.os ~= "Linux" or jit.arch ~= "x64") then
        return nil, "The bundled lua.tools helper currently supports Linux x86_64 only."
    end

    local current_size = fs.file_size(BIN_PATH)
    if current_size ~= embedded.size then
        local compressed = utils.base64_decode(embedded.data)
        if not compressed or #compressed ~= embedded.compressed_size then
            return nil, "The bundled lua.tools helper could not be decoded. Reinstall STM-M."
        end

        local ok, err = fs.create_directories(BIN_DIR)
        if not ok and err then
            return nil, "Could not create STM-M helper directory: " .. tostring(err)
        end

        local compressed_path = BIN_PATH .. ".gz"
        local temporary_path = BIN_PATH .. ".tmp"
        local file, open_error = io.open(compressed_path, "wb")
        if not file then
            return nil, "Could not prepare lua.tools helper: " .. tostring(open_error)
        end
        local wrote, write_error = file:write(compressed)
        file:flush()
        file:close()
        if not wrote then
            os.remove(compressed_path)
            return nil, "Could not write compressed lua.tools helper: " .. tostring(write_error)
        end

        local command = host_command("/usr/bin/gzip -dc " .. shell_quote(compressed_path)
            .. " > " .. shell_quote(temporary_path))
        local _, decompress_status = utils.exec(command)
        os.remove(compressed_path)
        if decompress_status ~= 0 or fs.file_size(temporary_path) ~= embedded.size then
            os.remove(temporary_path)
            return nil, "Could not extract the bundled lua.tools helper. The system gzip utility may be unavailable."
        end

        local renamed, rename_error = os.rename(temporary_path, BIN_PATH)
        if not renamed then
            os.remove(temporary_path)
            return nil, "Could not install lua.tools helper: " .. tostring(rename_error)
        end
    end

    local _, chmod_status = utils.exec(host_command("/usr/bin/chmod 700 " .. shell_quote(BIN_PATH)))
    if chmod_status ~= 0 then
        return nil, "Could not make the bundled lua.tools helper executable."
    end

    return BIN_PATH
end

return Helper
