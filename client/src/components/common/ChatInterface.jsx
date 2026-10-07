import React, { useState, useRef, useEffect } from "react";
import { ArrowRight, Bot, User, MessageSquare, Zap } from "lucide-react";
import toast from "react-hot-toast";
import MarkdownViewer from "../renderers/MarkdownViewer";

const API_BASE = "http://localhost:5000/api";

/**
 * ChatInterface — upgraded with SSE streaming.
 *
 * Streams tokens from the backend in real-time so the user sees the
 * AI response appear word-by-word instead of waiting for the full reply.
 *
 * Falls back to the previous non-streaming behaviour if the backend
 * returns a plain JSON response.
 */
const ChatInterface = ({ videoUrl, sessionId }) => {
    const [messages, setMessages]     = useState([]);
    const [input, setInput]           = useState("");
    const [loading, setLoading]       = useState(false);
    const [streamingText, setStreamingText] = useState("");
    const messagesEndRef = useRef(null);
    const abortRef       = useRef(null); // AbortController for cancelling streams

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, loading, streamingText]);

    // Clean up any in-flight stream when component unmounts
    useEffect(() => () => abortRef.current?.abort(), []);

    const handleSend = async (e) => {
        e.preventDefault();
        if (!input.trim() || loading) return;

        const userMessage = input.trim();
        setInput("");
        setMessages(prev => [...prev, { role: "user", content: userMessage }]);
        setLoading(true);
        setStreamingText("");

        const token = localStorage.getItem("token");

        try {
            abortRef.current = new AbortController();

            const response = await fetch(`${API_BASE}/youtube/chat`, {
                method:  "POST",
                headers: {
                    "Content-Type":  "application/json",
                    "Authorization": token ? `Bearer ${token}` : "",
                },
                body:   JSON.stringify({ message: userMessage, videoUrl, sessionId, stream: true }),
                signal: abortRef.current.signal,
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData.message || `HTTP ${response.status}`);
            }

            const contentType = response.headers.get("content-type") || "";

            // ── SSE streaming path ──────────────────────────────────────
            if (contentType.includes("text/event-stream")) {
                const reader  = response.body.getReader();
                const decoder = new TextDecoder();
                let accumulated = "";

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    const rawText = decoder.decode(value, { stream: true });
                    const lines   = rawText.split("\n");

                    for (const line of lines) {
                        if (!line.startsWith("data: ")) continue;
                        try {
                            const parsed = JSON.parse(line.slice(6));

                            if (parsed.error) {
                                throw new Error(parsed.error);
                            }

                            if (parsed.chunk) {
                                accumulated += parsed.chunk;
                                setStreamingText(accumulated);
                            }

                            if (parsed.done) {
                                // Commit the final streamed message
                                setMessages(prev => [
                                    ...prev,
                                    { role: "assistant", content: accumulated },
                                ]);
                                setStreamingText("");
                            }
                        } catch (parseErr) {
                            // Ignore malformed SSE lines
                        }
                    }
                }
            } else {
                // ── Non-streaming fallback (plain JSON) ─────────────────
                const data = await response.json();
                if (data.success) {
                    setMessages(prev => [
                        ...prev,
                        { role: "assistant", content: data.response },
                    ]);
                } else {
                    throw new Error(data.message || "Failed to get response");
                }
            }
        } catch (error) {
            if (error.name === "AbortError") return; // User navigated away
            toast.error(error.message || "Failed to send message");
            // Remove optimistic user message on hard failure
            setMessages(prev => prev.filter((_, i) => i !== prev.length - 1));
            setStreamingText("");
        } finally {
            setLoading(false);
        }
    };

    const stopStream = () => {
        abortRef.current?.abort();
        if (streamingText) {
            setMessages(prev => [...prev, { role: "assistant", content: streamingText + " _(interrupted)_" }]);
            setStreamingText("");
        }
        setLoading(false);
    };

    return (
        <div className="max-w-3xl mx-auto h-full flex flex-col min-h-[500px]">

            {/* CHAT HISTORY */}
            <div className="flex-1 border border-gray-100 bg-gray-50 rounded-t-xl p-4 overflow-y-auto custom-scroll flex flex-col gap-6">

                {messages.length === 0 && !streamingText ? (
                    <div className="flex flex-col items-center justify-center h-full text-gray-400">
                        <div className="p-4 bg-purple-50 rounded-full mb-3">
                            <MessageSquare className="w-8 h-8 text-purple-400" />
                        </div>
                        <p className="font-medium text-gray-600">The AI has analyzed the video.</p>
                        <p className="text-sm">Ask questions like "What is the main conclusion?"</p>
                        <div className="mt-3 flex items-center gap-1.5 text-xs text-purple-500 bg-purple-50 px-3 py-1.5 rounded-full">
                            <Zap className="w-3 h-3" />
                            <span>Streaming responses enabled</span>
                        </div>
                    </div>
                ) : (
                    messages.map((msg, index) => (
                        <div
                            key={index}
                            className={`flex gap-4 ${msg.role === "user" ? "flex-row-reverse" : "flex-row"}`}
                        >
                            <div className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center mt-1 shadow-sm ${
                                msg.role === "user" ? "bg-blue-600" : "bg-purple-600"
                            }`}>
                                {msg.role === "user"
                                    ? <User className="w-5 h-5 text-white" />
                                    : <Bot  className="w-5 h-5 text-white" />}
                            </div>
                            <div className={`max-w-[80%] p-4 rounded-2xl ${
                                msg.role === "user"
                                    ? "bg-blue-600 text-white rounded-tr-none shadow-md"
                                    : "bg-white border border-gray-200 text-gray-800 rounded-tl-none shadow-sm"
                            }`}>
                                {msg.role === "user"
                                    ? <p className="text-sm">{msg.content}</p>
                                    : <MarkdownViewer content={msg.content} />}
                            </div>
                        </div>
                    ))
                )}

                {/* Live streaming bubble */}
                {streamingText && (
                    <div className="flex gap-4 flex-row">
                        <div className="w-8 h-8 shrink-0 rounded-full bg-purple-600 flex items-center justify-center shadow-sm">
                            <Bot className="w-5 h-5 text-white" />
                        </div>
                        <div className="max-w-[80%] bg-white border border-purple-200 p-4 rounded-2xl rounded-tl-none shadow-sm relative">
                            <MarkdownViewer content={streamingText} />
                            {/* Blinking cursor */}
                            <span className="inline-block w-2 h-4 bg-purple-400 ml-0.5 animate-pulse align-text-bottom" />
                        </div>
                    </div>
                )}

                {/* Typing indicator (before first token arrives) */}
                {loading && !streamingText && (
                    <div className="flex gap-4 flex-row">
                        <div className="w-8 h-8 shrink-0 rounded-full bg-purple-600 flex items-center justify-center shadow-sm">
                            <Bot className="w-5 h-5 text-white" />
                        </div>
                        <div className="bg-white border border-gray-200 p-4 rounded-2xl rounded-tl-none flex items-center gap-1.5 shadow-sm">
                            <div className="w-2 h-2 bg-purple-400 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                            <div className="w-2 h-2 bg-purple-400 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                            <div className="w-2 h-2 bg-purple-400 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                        </div>
                    </div>
                )}

                <div ref={messagesEndRef} />
            </div>

            {/* INPUT AREA */}
            <form
                onSubmit={handleSend}
                className="relative bg-white border border-t-0 border-gray-200 rounded-b-xl p-2 shrink-0 flex items-center gap-2"
            >
                <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Ask a question about the video..."
                    disabled={loading}
                    className="flex-1 py-3 pl-4 pr-4 bg-gray-50 border border-transparent rounded-lg outline-none focus:bg-white focus:border-purple-300 focus:ring-2 focus:ring-purple-100 transition-all disabled:opacity-50"
                />
                {loading ? (
                    <button
                        type="button"
                        onClick={stopStream}
                        className="p-2 bg-red-500 text-white rounded-md hover:bg-red-600 transition-colors shrink-0"
                        title="Stop generation"
                    >
                        <span className="w-4 h-4 flex items-center justify-center font-bold text-xs">■</span>
                    </button>
                ) : (
                    <button
                        type="submit"
                        disabled={!input.trim()}
                        className="p-2 bg-purple-600 text-white rounded-md hover:bg-purple-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed shrink-0"
                    >
                        <ArrowRight className="w-4 h-4" />
                    </button>
                )}
            </form>
        </div>
    );
};

export default ChatInterface;
