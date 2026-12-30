"""Create a secrets-free local proxy configuration and start LiteLLM."""
import json
import os


def names(value):
    return [name.strip() for name in value.split(",") if name.strip()]


def passthrough(params):
    """Let IAUT's passthrough reach the official provider with this key, but never with a key for another server."""
    provider, base = params["model"].split("/")[0], params.get("api_base", "")
    hosts = {"openai": "https://api.openai.com", "anthropic": "https://api.anthropic.com"}
    if provider in hosts and (not base or base.rstrip("/") in (hosts[provider], hosts[provider] + "/v1")):
        params["use_in_pass_through"] = True


def configuration(env):
    light = env.get("IAUT_LIGHT_MODEL", "qwen3.5:9b")
    base = env.get("IAUT_OLLAMA_API_BASE", "http://ollama:11434")
    models = [{
        "model_name": "light",
        "litellm_params": {"model": "ollama_chat/" + light, "api_base": base, "num_ctx": 8192, "think": False, "keep_alive": "20m"},
    }]
    heavy = env.get("IAUT_HEAVY_MODEL", "").strip()
    if heavy:
        external = env.get("IAUT_HEAVY_EXTERNAL", "false") == "true"
        params = {"model": heavy if external else "ollama_chat/" + heavy}
        if env.get("IAUT_HEAVY_API_BASE", "") or not external:
            params["api_base"] = env.get("IAUT_HEAVY_API_BASE", "") or base
        if external:
            params["api_key"] = "os.environ/IAUT_HEAVY_API_KEY"
            passthrough(params)
        else:
            params["keep_alive"] = "10m"
            # Hidden thinking can improve answers but multiplies response time on modest hardware.
            if env.get("IAUT_HEAVY_THINK", ""):
                params["think"] = env["IAUT_HEAVY_THINK"] == "true"
            params["num_ctx"] = int(env.get("IAUT_HEAVY_CONTEXT", "") or 32768)
        models.append({"model_name": "heavy", "litellm_params": params})
    # Additional choices for IAUT's model selector, listed under their own names.
    for name in names(env.get("IAUT_LOCAL_MODELS", "")):
        models.append({"model_name": name, "litellm_params": {
            "model": "ollama_chat/" + name, "api_base": base, "num_ctx": 32768, "keep_alive": "10m"}})
    for name in names(env.get("IAUT_EXTERNAL_MODELS", "")):
        if not env.get("IAUT_EXTERNAL_API_KEY", "") and not env.get("IAUT_EXTERNAL_API_BASE", ""):
            continue  # external AI needs a key
        params = {"model": name, "api_key": "os.environ/IAUT_EXTERNAL_API_KEY"}
        if env.get("IAUT_EXTERNAL_API_BASE", ""):
            params["api_base"] = env["IAUT_EXTERNAL_API_BASE"]
        passthrough(params)
        models.append({"model_name": name, "litellm_params": params})
    speech = env.get("IAUT_WHISPER_MODEL", "").strip()
    if speech:
        models.append({
            "model_name": "speech",
            "litellm_params": {
                "model": "openai/" + speech,
                "api_base": env.get("IAUT_WHISPER_API_BASE", "http://whisper:8000/v1"),
                "api_key": "local-whisper",
            },
            "model_info": {"mode": "audio_transcription"},
        })
    return {
        "model_list": models,
        "router_settings": {"num_retries": 0, "fallbacks": []},
        "litellm_settings": {"drop_params": True, "turn_off_message_logging": True, "telemetry": False},
        "general_settings": {"disable_spend_logs": True},
    }


if __name__ == "__main__":
    path = "/tmp/iaut-litellm.json"
    with open(path, "w", encoding="utf-8") as output:
        json.dump(configuration(os.environ), output)
    os.execvp("litellm", ["litellm", "--config", path, "--host", os.environ.get("IAUT_LITELLM_BIND", "0.0.0.0"), "--port", "4000"])
