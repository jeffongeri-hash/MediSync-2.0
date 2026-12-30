import { Skeleton } from "../motion-primitives";
import "../home.css";
import "../motion.css";
import "./workspace.css";

export function WorkspaceLoading() {
  return (
    <div className="home-root ws-root">
      <main className="home">
        <div className="home-hero">
          <div className="home-stage">
            <div className="wk-demo-top">
              <Skeleton lines={3} label="Loading live snapshot" testId="route-skeleton" />
              <div className="wk-kpis">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="wk-kpi"><Skeleton lines={2} label="Loading metric" /></div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
