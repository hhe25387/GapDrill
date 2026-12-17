import { ref } from 'vue'

/** Browser text-to-speech in English (no network, no AI). `supported` is false where the API is missing. */
export function useSpeech() {
  const supported = ref(typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined')
  function speak(text: string) {
    if (!supported.value || !text) return
    const synth = window.speechSynthesis
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-US'
    u.rate = 0.9
    const voice = synth.getVoices().find((v) => v.lang.startsWith('en-US')) ?? synth.getVoices().find((v) => v.lang.startsWith('en'))
    if (voice) u.voice = voice
    synth.speak(u)
  }
  return { supported, speak }
}
