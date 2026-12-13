local millennium = require("millennium")
local rpc = require("rpc_functions")

local Plugin = {}
local versionCheckerPid = nil

local function set_result(prefix, result)
    millennium.config.set(prefix .. "_output", result.output or "")
    millennium.config.set(prefix .. "_result", result.ok and "success" or "error")
end

function Plugin.on_load()
    print("[STM-M] Backend initialized")

    local version = rpc.getVersion()
    millennium.config.set("stm_version_output", version.output)
    millennium.config.set("stm_version_result", version.ok and "success" or "error")

    millennium.config.on_change(function(key, value)
        if key == "stm_latest_version_request" then
            local latest = rpc.getLatestVersion()
            millennium.config.set("stm_latest_version_output", latest.version or "")
            millennium.config.set("stm_latest_version_result", latest.ok and "success" or "error")
            if not latest.ok then print("[STM-M] Latest version unavailable: " .. tostring(latest.error)) end
            return
        end

        if key == "stm_version_request" then
            local result = rpc.getVersion()
            millennium.config.set("stm_version_output", result.output)
            millennium.config.set("stm_version_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_update_request" then
            print("[STM-M] Starting STM update")
            millennium.config.set("stm_update_result", "running")
            local result = rpc.updateSTM()
            millennium.config.set("stm_update_output", result.output)
            millennium.config.set("stm_version_output", result.version)
            millennium.config.set("stm_update_result", result.ok and "success" or "error")
            print("[STM-M] STM update completed")
            return
        end

        if key == "stm_status_request" then
            print("[STM-M] Received status request")
            set_result("stm_status", rpc.getStatus())
            return
        end

        if key == "stm_logs_request" then
            print("[STM-M] Received logs request")
            set_result("stm_logs", rpc.getLogs())
            return
        end

        if key == "stm_report_request" then
            print("[STM-M] Received report request")
            set_result("stm_report", rpc.generateReport())
            return
        end

        if key == "stm_settings_refresh_request" then
            local result = rpc.getSettings()
            millennium.config.set("stm_settings_status_output", result.output or "")
            millennium.config.set("stm_settings_steam_key_status", result.steam_key_status or "Not exposed by STM config get")
            millennium.config.set("stm_settings_refresh_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_hubcap_stats_request" then
            local result = rpc.getHubcapStats()
            millennium.config.set("stm_hubcap_stats_output", result.output or "")
            millennium.config.set("stm_hubcap_stats_result", result.ok and "success" or "error")
            millennium.config.set("stm_hubcap_stats_stale", result.stale and "true" or "false")
            return
        end

        if key == "stm_luatools_status_request" then
            local result = rpc.getLuaToolsStatus()
            millennium.config.set("stm_luatools_status_output", result.output or "")
            millennium.config.set("stm_luatools_status_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_luatools_login_request" then
            local result = rpc.startLuaToolsLogin()
            millennium.config.set("stm_luatools_login_output", result.output or "")
            millennium.config.set("stm_luatools_login_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_luatools_code_request" then
            if value == nil or value == "" then return end
            local code = tostring(value)
            millennium.config.set("stm_luatools_code_request", "")
            local result = rpc.connectLuaToolsCode(code)
            code = nil
            millennium.config.set("stm_luatools_code_output", result.output or "")
            millennium.config.set("stm_luatools_code_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_luatools_logout_request" then
            local result = rpc.logoutLuaTools()
            millennium.config.set("stm_luatools_logout_output", result.output or "")
            millennium.config.set("stm_luatools_logout_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_settings_save_request" then
            if value == nil or value == "" then return end
            local request = tostring(value or "")
            millennium.config.set("stm_settings_save_request", "")
            local setting, settingValue = request:match("^([^\n]+)\n(.*)$")
            if not setting then
                millennium.config.set("stm_settings_save_output", "Malformed settings request.")
                millennium.config.set("stm_settings_save_result", "error")
                return
            end
            local result = rpc.saveSetting(setting, settingValue)
            settingValue = nil
            millennium.config.set("stm_settings_save_output", result.output or "")
            millennium.config.set("stm_settings_save_result", result.ok and "success" or "error")
            return
        end

        if key == "stm_settings_unset_request" then
            if value == nil or value == "" then return end
            local setting = tostring(value or "")
            millennium.config.set("stm_settings_unset_request", "")
            local result = rpc.unsetSetting(setting)
            millennium.config.set("stm_settings_unset_output", result.output or "")
            millennium.config.set("stm_settings_unset_result", result.ok and "success" or "error")
            return
        end
    end)

    millennium.ready()

    local worker = rpc.startLatestVersionChecker()
    if worker.ok then
        versionCheckerPid = worker.pid
        print("[STM-M] Background version checker started. PID: " .. tostring(versionCheckerPid))
    else
        print("[STM-M] Failed to start version checker: " .. tostring(worker.error))
    end
end

function Plugin.on_unload()
    print("[STM-M] Backend unloading")
    if versionCheckerPid then
        rpc.stopLatestVersionChecker(versionCheckerPid)
        versionCheckerPid = nil
    end
    print("[STM-M] Background version checker stopped")
end

return Plugin
