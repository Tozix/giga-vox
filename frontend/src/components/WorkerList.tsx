import { WorkerNode } from "@/types/api";
import dayjs from "dayjs";

interface WorkerListProps {
  workers: WorkerNode[];
}

export const WorkerList = ({ workers }: WorkerListProps) => {
  const getStatusColor = (status: string) => {
    switch (status) {
      case "ONLINE":
        return "bg-green-100 text-green-800 border-green-200";
      case "DRAINING":
        return "bg-yellow-100 text-yellow-800 border-yellow-200";
      default:
        return "bg-gray-100 text-gray-800 border-gray-200";
    }
  };

  return (
    <div className="mt-8">
      <h2 className="text-xl font-bold text-gray-900 mb-4 flex items-center">
        <span className="mr-2">🖥️</span> Подключенные воркеры
      </h2>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {workers.map((worker) => (
          <div
            key={worker.id}
            className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 hover:shadow-md transition-shadow"
          >
            <div className="flex justify-between items-start mb-3">
              <div>
                <h3 className="font-mono text-sm font-bold text-blue-600">
                  {worker.nodeId}
                </h3>
                <p className="text-xs text-gray-500">
                  v{worker.version || "unknown"}
                </p>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getStatusColor(
                  worker.status,
                )}`}
              >
                {worker.status}
              </span>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">Задачи:</span>
                <span className="font-medium">
                  {worker.activeJobs} / {worker.maxQueue}
                </span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-1.5">
                <div
                  className="bg-blue-500 h-1.5 rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min((worker.activeJobs / worker.maxQueue) * 100, 100)}%`,
                  }}
                ></div>
              </div>

              <div className="pt-2 border-t border-gray-50 mt-2 grid grid-cols-2 gap-2 text-[10px]">
                <div>
                  <p className="text-gray-400 uppercase">CPU</p>
                  <p className="font-medium text-gray-700">
                    {worker.capacityCpu || "N/A"} Cores
                  </p>
                </div>
                <div>
                  <p className="text-gray-400 uppercase">RAM</p>
                  <p className="font-medium text-gray-700">
                    {worker.capacityMemMb
                      ? `${(worker.capacityMemMb / 1024).toFixed(1)} GB`
                      : "N/A"}
                  </p>
                </div>
              </div>

              <div className="mt-2 text-[10px] text-gray-400 italic">
                Последний пинг: {dayjs(worker.lastSeenAt).format("HH:mm:ss")}
              </div>
            </div>
          </div>
        ))}
        {workers.length === 0 && (
          <div className="col-span-full py-8 text-center bg-gray-50 rounded-xl border border-dashed border-gray-300">
            <p className="text-sm text-gray-500">Нет активных воркеров</p>
          </div>
        )}
      </div>
    </div>
  );
};
