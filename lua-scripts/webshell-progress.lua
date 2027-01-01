-- webshell-progress.lua
-- Writes progress.json as a plain list, one entry per video:
--   [{"title":"Item 1","index":0,"position":1400.0,"duration":1420.0,
--     "finished":true,"updatedAt":1767225600},
--    {"title":"Item 2","index":1,"position":51.03,"duration":1400.0,
--     "finished":false,"updatedAt":1767225660}]
-- title    = force-media-title, i.e. the name from video_list.name.
--            The caller must make titles unique per item; it is the
--            only identity mpv exposes for an external playlist item.
-- index    = order the item first loaded in this session
-- position = seconds watched (time-pos), duration = total seconds
-- finished = true only on a real end-of-file of that item
--
-- State machine, to avoid recording the next item with the previous
-- item's position while it is still loading:
--   * A title change never records anything. It only marks the new
--     item as pending.
--   * An item is bound (trusted) only after file-loaded plus a short
--     settle delay with the title unchanged, so title, position and
--     duration all belong to the same item.
--   * The periodic tick, pause and seek only record the bound item,
--     and only while the current title is still its title.
--   * end-file closes the bound item; eof marks it finished.
local OUT = "/storage/emulated/0/Android/media/com.webshell/progress.json"
local utils = require "mp.utils"
local items = {}
local by_title = {}
local bound = nil
local loaded = false
local bind_timer = nil

local function write()
    local tmp = OUT .. ".tmp"
    local f, err = io.open(tmp, "w")
    if not f then
        mp.msg.warn("webshell-progress: cannot open " .. tmp ..
                    " (" .. tostring(err) .. ")")
        return
    end
    f:write(utils.format_json(items))
    f:close()
    os.rename(tmp, OUT)
end

local function current_title()
    local title = mp.get_property("force-media-title", "")
    if title == "" then return nil end
    return title
end

local function record_bound()
    if not bound then return end
    if current_title() ~= bound.title then return end
    local duration = mp.get_property_number("duration", 0)
    if duration <= 0 then return end
    local position = mp.get_property_number("time-pos", 0)
    if position < 0 then position = 0 end
    if position > duration then position = duration end
    bound.position = position
    bound.duration = duration
    if position < duration * 0.9 then bound.finished = false end
    bound.updatedAt = os.time()
    write()
end

local function bind(title)
    if not loaded then return end
    if current_title() ~= title then return end
    if mp.get_property_number("duration", 0) <= 0 then return end
    local entry = by_title[title]
    if not entry then
        entry = {
            title = title, index = #items, position = 0,
            duration = 0, finished = false, updatedAt = os.time(),
        }
        items[#items + 1] = entry
        by_title[title] = entry
    end
    bound = entry
    record_bound()
end

local function schedule_bind()
    if bind_timer then bind_timer:kill() end
    local title = current_title()
    if not title then return end
    bind_timer = mp.add_timeout(0.5, function()
        bind_timer = nil
        bind(title)
    end)
end

mp.register_event("start-file", function()
    loaded = false
    bound = nil
    if bind_timer then bind_timer:kill() bind_timer = nil end
end)

mp.register_event("file-loaded", function()
    loaded = true
    schedule_bind()
end)

mp.register_event("playback-restart", function()
    if bound then
        record_bound()
    elseif loaded then
        schedule_bind()
    end
end)

mp.register_event("seek", function()
    if bound then record_bound() end
end)

mp.register_event("end-file", function(e)
    if bound then
        if e.reason == "eof" then
            bound.position = bound.duration
            bound.finished = true
            bound.updatedAt = os.time()
            write()
        else
            record_bound()
        end
    end
    loaded = false
    bound = nil
    if bind_timer then bind_timer:kill() bind_timer = nil end
end)

mp.register_event("shutdown", function()
    record_bound()
end)

mp.observe_property("pause", "bool", function(_, paused)
    if paused then record_bound() end
end)

-- Title changes only schedule a bind check; they never record, so a
-- loading item cannot inherit the previous item's position.
mp.observe_property("force-media-title", "string", function()
    if not loaded then return end
    if bound and current_title() ~= bound.title then bound = nil end
    if not bound then schedule_bind() end
end)

mp.add_periodic_timer(3, record_bound)
