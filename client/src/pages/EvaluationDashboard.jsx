import React, { useState, useEffect } from "react";
import { Activity, Zap, DollarSign, Search, AlertCircle, RefreshCw } from "lucide-react";
import api from "../api/axios";
import toast from "react-hot-toast";

/**
 * EvaluationDashboard — developer / admin view.
 * Shows AI request metrics: latency, tokens, cost, RAG stats.
 */
const EvaluationDashboard = () => {
    const [summary, setSummary]     = useState(null);
    const [records, setRecords]     = useState([]);
    const [loading, setLoading]     = useState(false);
    const [refreshKey, setRefreshKey] = useState(0);

    const fetchData = async () => {
        setLoading(true);
        try {
            const [sumRes, recRes] = await Promise.all([
                api.get("/evaluations/summary"),
                api.get("/evaluations?limit=20"),
            ]);
            if (sumRes.data.success) setSummary(sumRes.data.summary);
            if (recRes.data.success) setRecords(recRes.data.evals);
        } catch (err) {
            toast.error("Failed to load evaluation data");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchData(); }, [refreshKey]);

    const fmt = (n, decimals = 1) =>
        n == null ? "—" : Number(n).toFixed(decimals);

    const statusColor = (s) => {
        if (s === "success") return "text-green-600 bg-green-50";
        if (s === "error")   return "text-red-600   bg-red-50";
        return "text-yellow-600 bg-yellow-50";
    };

    return (
        <div className="h-full overflow-y-auto p-4 md:p-6 flex flex-col gap-6 text-slate-700 custom-scroll">

            {/* Header */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-indigo-50 rounded-lg">
                        <Activity className="w-6 h-6 text-indigo-600" />
                    </div>
                    <div>
                        <h1 className="text-xl font-bold text-gray-900">AI Evaluation Dashboard</h1>
                        <p className="text-sm text-gray-500">Real-time GenAI performance metrics</p>
                    </div>
                </div>
                <button
                    onClick={() => setRefreshKey(k => k + 1)}
                    disabled={loading}
                    className="flex items-center gap-2 px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm hover:bg-gray-50 transition disabled:opacity-50"
                >
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                    Refresh
                </button>
            </div>

            {/* Summary Cards */}
            {summary && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <StatCard icon={<Activity className="w-5 h-5 text-blue-600" />}  bg="bg-blue-50"   label="Total Requests"   value={summary.totalRequests} />
                    <StatCard icon={<Zap      className="w-5 h-5 text-purple-600" />} bg="bg-purple-50" label="Avg Latency"      value={`${fmt(summary.avgLatencyMs)} ms`} />
                    <StatCard icon={<DollarSign className="w-5 h-5 text-green-600"/>} bg="bg-green-50"  label="Est. Total Cost"  value={`$${fmt(summary.totalCost, 6)}`} />
                    <StatCard icon={<Search  className="w-5 h-5 text-orange-600" />}  bg="bg-orange-50" label="RAG Requests"     value={summary.ragRequests} />
                </div>
            )}

            {/* Token Usage */}
            {summary && (
                <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
                    <h2 className="text-base font-semibold text-gray-800 mb-4">Token Usage (averages per request)</h2>
                    <div className="grid grid-cols-3 gap-4">
                        <TokenStat label="Input Tokens"  value={fmt(summary.avgInputTokens,  0)} />
                        <TokenStat label="Output Tokens" value={fmt(summary.avgOutputTokens, 0)} />
                        <TokenStat label="RAG Avg Chunks" value={fmt(summary.avgChunksRetrieved)} />
                    </div>
                </div>
            )}

            {/* Recent Requests Table */}
            <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
                <div className="p-4 border-b border-gray-100">
                    <h2 className="text-base font-semibold text-gray-800">Recent AI Requests</h2>
                </div>

                {loading ? (
                    <div className="flex justify-center items-center p-12">
                        <span className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                    </div>
                ) : records.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-12 text-gray-400">
                        <AlertCircle className="w-8 h-8 mb-2" />
                        <p>No evaluation records yet. Make some AI requests first.</p>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
                                <tr>
                                    {["Operation","Status","Latency","Tokens In","Tokens Out","RAG","Chunks","Cost","Time"].map(h => (
                                        <th key={h} className="px-4 py-3 text-left font-medium">{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {records.map((r) => (
                                    <tr key={r._id} className="hover:bg-gray-50 transition-colors">
                                        <td className="px-4 py-3 font-medium capitalize">{r.operation}</td>
                                        <td className="px-4 py-3">
                                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColor(r.status)}`}>
                                                {r.status}
                                            </span>
                                        </td>
                                        <td className="px-4 py-3">{fmt(r.totalLatencyMs, 0)} ms</td>
                                        <td className="px-4 py-3">{r.inputTokens  || "—"}</td>
                                        <td className="px-4 py-3">{r.outputTokens || "—"}</td>
                                        <td className="px-4 py-3">{r.ragUsed ? "✅" : "—"}</td>
                                        <td className="px-4 py-3">{r.chunksRetrieved || "—"}</td>
                                        <td className="px-4 py-3">${fmt(r.estimatedCostUsd, 6)}</td>
                                        <td className="px-4 py-3 text-gray-400 text-xs">
                                            {new Date(r.createdAt).toLocaleTimeString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

const StatCard = ({ icon, bg, label, value }) => (
    <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm flex items-center gap-3">
        <div className={`p-2 ${bg} rounded-lg shrink-0`}>{icon}</div>
        <div>
            <p className="text-xs text-gray-500">{label}</p>
            <p className="text-lg font-bold text-gray-900">{value}</p>
        </div>
    </div>
);

const TokenStat = ({ label, value }) => (
    <div className="text-center">
        <p className="text-2xl font-bold text-gray-800">{value}</p>
        <p className="text-xs text-gray-500 mt-1">{label}</p>
    </div>
);

export default EvaluationDashboard;
