import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("litellm_start", pathlib.Path(__file__).with_name("litellm-start.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LiteLLMTests(unittest.TestCase):
    def test_local_speech_route_preserves_provider_and_mode(self):
        config = module.configuration({"IAUT_WHISPER_MODEL": "deepdml/faster-whisper-large-v3-turbo-ct2",
                                       "IAUT_WHISPER_API_BASE": "http://127.0.0.1:8001/v1"})
        speech = config["model_list"][1]
        self.assertEqual(speech["model_name"], "speech")
        self.assertEqual(speech["model_info"]["mode"], "audio_transcription")
        self.assertEqual(speech["litellm_params"]["model"], "openai/deepdml/faster-whisper-large-v3-turbo-ct2")
        self.assertEqual(speech["litellm_params"]["api_base"], "http://127.0.0.1:8001/v1")
        self.assertNotIn("num_ctx", speech["litellm_params"])
        self.assertNotIn("keep_alive", speech["litellm_params"])
        self.assertEqual(config["router_settings"]["fallbacks"], [])

    def test_default_light_only_and_no_automatic_fallbacks(self):
        config = module.configuration({})
        self.assertEqual([m["model_name"] for m in config["model_list"]], ["light"])
        self.assertEqual(config["router_settings"]["fallbacks"], [])
        self.assertEqual(config["router_settings"]["num_retries"], 0)
        self.assertEqual(config["model_list"][0]["litellm_params"]["keep_alive"], "20m")

    def test_additional_models_keep_their_names_and_keys_private(self):
        config = module.configuration({"IAUT_LOCAL_MODELS": "gemma:12b, ", "IAUT_EXTERNAL_MODELS": "openai/gpt,anthropic/claude",
                                       "IAUT_EXTERNAL_API_KEY": "secret", "IAUT_OLLAMA_API_BASE": "http://local:11434"})
        self.assertEqual([m["model_name"] for m in config["model_list"]], ["light", "gemma:12b", "openai/gpt", "anthropic/claude"])
        self.assertEqual(config["model_list"][1]["litellm_params"]["api_base"], "http://local:11434")
        self.assertEqual(config["model_list"][2]["litellm_params"], {"model": "openai/gpt", "api_key": "os.environ/IAUT_EXTERNAL_API_KEY", "use_in_pass_through": True})
        self.assertNotIn("secret", str(config))

    def test_external_models_need_a_key(self):
        config = module.configuration({"IAUT_EXTERNAL_MODELS": "openai/gpt"})
        self.assertEqual([m["model_name"] for m in config["model_list"]], ["light"])

    def test_passthrough_never_sends_a_key_to_another_provider(self):
        def heavy(model, base=""):
            return module.configuration({"IAUT_HEAVY_MODEL": model, "IAUT_HEAVY_EXTERNAL": "true", "IAUT_HEAVY_API_BASE": base})["model_list"][1]["litellm_params"]
        self.assertTrue(heavy("anthropic/claude")["use_in_pass_through"])
        self.assertNotIn("api_base", heavy("anthropic/claude"))
        self.assertTrue(heavy("openai/gpt", "https://api.openai.com/v1")["use_in_pass_through"])
        self.assertNotIn("use_in_pass_through", heavy("openai/gpt", "https://provider.example/v1"))
        self.assertNotIn("use_in_pass_through", heavy("gemini/pro"))

    def test_heavy_local_and_external_mapping_does_not_persist_keys(self):
        config = module.configuration({"IAUT_HEAVY_MODEL": "large", "IAUT_OLLAMA_API_BASE": "http://local:11434"})
        self.assertEqual(config["model_list"][1]["litellm_params"]["model"], "ollama_chat/large")
        self.assertEqual(config["model_list"][1]["litellm_params"]["keep_alive"], "10m")
        self.assertEqual(config["model_list"][1]["litellm_params"]["num_ctx"], 32768)
        config = module.configuration({"IAUT_HEAVY_MODEL": "openai/model", "IAUT_HEAVY_EXTERNAL": "true",
                                       "IAUT_HEAVY_API_BASE": "https://provider.example/v1", "IAUT_HEAVY_API_KEY": "secret"})
        params = config["model_list"][1]["litellm_params"]
        self.assertEqual(params["model"], "openai/model")
        self.assertEqual(params["api_key"], "os.environ/IAUT_HEAVY_API_KEY")
        self.assertNotIn("secret", str(config))
        self.assertNotIn("keep_alive", params)
        self.assertNotIn("num_ctx", params)


if __name__ == "__main__":
    unittest.main()
