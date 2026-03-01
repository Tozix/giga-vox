import { WorkerList } from "@/components/WorkerList";
import { apiService } from "@/services/api";
import type { ApiToken, WorkerNode } from "@/types/api";
import dayjs from "dayjs";
import { FormEvent, useEffect, useState } from "react";

export const AdminPage = () => {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTokenName, setNewTokenName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingToken, setEditingToken] = useState<ApiToken | null>(null);
  const [editName, setEditName] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [copiedTokenId, setCopiedTokenId] = useState<number | null>(null);
  const [workers, setWorkers] = useState<WorkerNode[]>([]);

  useEffect(() => {
    loadTokens();
    loadWorkers();
    const interval = setInterval(loadWorkers, 15000);
    return () => clearInterval(interval);
  }, []);

  const loadWorkers = async () => {
    try {
      const data = await apiService.getWorkers();
      setWorkers(data);
    } catch (err) {
      console.error("Failed to load workers:", err);
    }
  };

  const loadTokens = async () => {
    try {
      setLoading(true);
      const data = await apiService.getTokens();
      setTokens(data);
      setError("");
    } catch (err: any) {
      setError(err.response?.data?.detail || "Ошибка загрузки токенов");
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim()) {
      setError("Введите название токена");
      return;
    }

    try {
      setCreating(true);
      const newToken = await apiService.createToken({ name: newTokenName });
      setTokens([...tokens, newToken]);
      setNewTokenName("");
      setShowCreateForm(false);
      setError("");
    } catch (err: any) {
      setError(err.response?.data?.detail || "Ошибка создания токена");
    } finally {
      setCreating(false);
    }
  };

  const handleEdit = (token: ApiToken) => {
    setEditingToken(token);
    setEditName(token.name);
    setEditActive(token.is_active);
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingToken || !editName.trim()) {
      return;
    }

    try {
      const updated = await apiService.updateToken(editingToken.id, {
        name: editName,
        is_active: editActive,
      });
      setTokens(
        tokens.map((t: ApiToken) => (t.id === updated.id ? updated : t)),
      );
      setEditingToken(null);
      setError("");
    } catch (err: any) {
      setError(err.response?.data?.detail || "Ошибка обновления токена");
    }
  };

  const handleDelete = async (tokenId: number) => {
    if (!confirm("Вы уверены, что хотите деактивировать этот токен?")) {
      return;
    }

    try {
      await apiService.deleteToken(tokenId);
      setTokens(
        tokens.map((t: ApiToken) =>
          t.id === tokenId ? { ...t, is_active: false } : t,
        ),
      );
      setError("");
    } catch (err: any) {
      setError(err.response?.data?.detail || "Ошибка удаления токена");
    }
  };

  const copyToClipboard = async (text: string, tokenId: number) => {
    await navigator.clipboard.writeText(text);
    setCopiedTokenId(tokenId);
    setTimeout(() => setCopiedTokenId(null), 2000);
  };

  const formatDate = (dateString: string) => {
    return dayjs(dateString).format("DD.MM.YYYY HH:mm:ss");
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="relative">
          <div className="w-16 h-16 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin"></div>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-2xl">🔑</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-6 sm:px-0">
      <div className="bg-white/80 backdrop-blur-xl shadow-2xl rounded-2xl border border-white/20 overflow-hidden">
        <div className="px-6 py-6 sm:px-8 sm:py-8">
          <div className="flex justify-between items-center mb-8">
            <div>
              <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
                Управление токенами
              </h1>
              <p className="mt-1 text-sm text-gray-600">
                Создавайте и управляйте API токенами
              </p>
            </div>
            <button
              onClick={() => {
                setShowCreateForm(!showCreateForm);
                setError("");
              }}
              className="inline-flex items-center px-5 py-3 border border-transparent text-sm font-medium rounded-xl text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 shadow-lg hover:shadow-xl transition-all duration-200 transform hover:-translate-y-0.5"
            >
              <span className="mr-2">{showCreateForm ? "✕" : "＋"}</span>
              {showCreateForm ? "Отмена" : "Создать токен"}
            </button>
          </div>

          {error && (
            <div className="mb-6 rounded-xl bg-red-50 border border-red-200 p-4 animate-shake">
              <div className="flex items-center">
                <span className="text-red-500 mr-2">⚠️</span>
                <div className="text-sm text-red-800">{error}</div>
              </div>
            </div>
          )}

          {/* Create Form */}
          {showCreateForm && (
            <div className="mb-8 p-6 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-2xl border border-blue-200/50 shadow-lg">
              <form onSubmit={handleCreate} className="space-y-4">
                <div>
                  <label
                    htmlFor="token_name"
                    className="block text-sm font-medium text-gray-700 mb-2"
                  >
                    Название токена
                  </label>
                  <input
                    id="token_name"
                    type="text"
                    value={newTokenName}
                    onChange={(e) => setNewTokenName(e.target.value)}
                    className="block w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 bg-white"
                    placeholder="Например: Мой токен"
                  />
                </div>
                <div className="flex space-x-3">
                  <button
                    type="submit"
                    disabled={creating}
                    className="inline-flex items-center px-5 py-2.5 border border-transparent text-sm font-medium rounded-xl text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 shadow-lg hover:shadow-xl transition-all duration-200"
                  >
                    {creating ? (
                      <>
                        <svg
                          className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          ></circle>
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                          ></path>
                        </svg>
                        Создание...
                      </>
                    ) : (
                      "Создать"
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="inline-flex items-center px-5 py-2.5 border border-gray-300 text-sm font-medium rounded-xl text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-all duration-200"
                  >
                    Отмена
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Tokens List */}
          {tokens.length === 0 ? (
            <div className="text-center py-12">
              <div className="mx-auto h-16 w-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                <span className="text-3xl">🔑</span>
              </div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">
                Токены не найдены
              </h3>
              <p className="text-sm text-gray-500">
                Создайте первый токен, чтобы начать работу
              </p>
            </div>
          ) : (
            <div className="overflow-hidden shadow-lg rounded-xl border border-gray-200">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gradient-to-r from-gray-50 to-gray-100">
                    <tr>
                      <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        ID
                      </th>
                      <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Название
                      </th>
                      <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Токен
                      </th>
                      <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Статус
                      </th>
                      <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Создан
                      </th>
                      <th className="px-6 py-4 text-right text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Действия
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {tokens.map((token: ApiToken, index: number) => (
                      <tr
                        key={token.id}
                        className="hover:bg-gradient-to-r hover:from-blue-50/50 hover:to-indigo-50/50 transition-all duration-200"
                        style={{ animationDelay: `${index * 50}ms` }}
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900">
                            #{token.id}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          {editingToken?.id === token.id ? (
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="block w-full px-3 py-2 border border-gray-300 rounded-lg shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                            />
                          ) : (
                            <div className="text-sm font-medium text-gray-900">
                              {token.name}
                            </div>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center space-x-2">
                            <span className="font-mono text-xs text-gray-600 bg-gray-100 px-2 py-1 rounded">
                              {token.token.substring(0, 24)}...
                            </span>
                            <button
                              onClick={() =>
                                copyToClipboard(token.token, token.id)
                              }
                              className="inline-flex items-center px-2.5 py-1.5 text-xs font-medium rounded-lg text-blue-600 bg-blue-50 hover:bg-blue-100 transition-all duration-200"
                            >
                              {copiedTokenId === token.id ? (
                                <>
                                  <span className="mr-1">✓</span>
                                  Скопировано
                                </>
                              ) : (
                                <>
                                  <span className="mr-1">📋</span>
                                  Копировать
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          {editingToken?.id === token.id ? (
                            <label className="flex items-center">
                              <input
                                type="checkbox"
                                checked={editActive}
                                onChange={(e) =>
                                  setEditActive(e.target.checked)
                                }
                                className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                              />
                              <span className="ml-2 text-sm text-gray-700">
                                {editActive ? "Активен" : "Неактивен"}
                              </span>
                            </label>
                          ) : (
                            <span
                              className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
                                token.is_active
                                  ? "bg-green-100 text-green-800"
                                  : "bg-red-100 text-red-800"
                              }`}
                            >
                              {token.is_active ? "✓ Активен" : "✕ Неактивен"}
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                          {formatDate(token.created_at)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                          {editingToken?.id === token.id ? (
                            <div className="flex space-x-2 justify-end">
                              <button
                                onClick={handleUpdate}
                                className="text-blue-600 hover:text-blue-900 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 transition-all duration-200"
                              >
                                Сохранить
                              </button>
                              <button
                                onClick={() => setEditingToken(null)}
                                className="text-gray-600 hover:text-gray-900 px-3 py-1.5 rounded-lg bg-gray-50 hover:bg-gray-100 transition-all duration-200"
                              >
                                Отмена
                              </button>
                            </div>
                          ) : (
                            <div className="flex space-x-2 justify-end">
                              <button
                                onClick={() => handleEdit(token)}
                                className="text-blue-600 hover:text-blue-900 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 transition-all duration-200"
                              >
                                ✏️ Редактировать
                              </button>
                              {token.is_active && (
                                <button
                                  onClick={() => handleDelete(token.id)}
                                  className="text-red-600 hover:text-red-900 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 transition-all duration-200"
                                >
                                  🚫 Деактивировать
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <WorkerList workers={workers} />
        </div>
      </div>
    </div>
  );
};
