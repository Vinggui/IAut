"""Create a secrets-free local proxy configuration and start LiteLLM."""
import json
import os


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
        params = {
            "model": heavy if external else "ollama_chat/" + heavy,
            "api_base": env.get("IAUT_HEAVY_API_BASE", base) or base,
        }
        if external:
            params["api_key"] = "os.environ/IAUT_HEAVY_API_KEY"
        else:
            params["keep_alive"] = "10m"
            params["num_ctx"] = 16384
        models.append({"model_name": "heavy", "litellm_params": params})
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
