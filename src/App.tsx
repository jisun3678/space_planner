import { useCallback, useEffect, useState } from 'react';
import { ApiError } from './api';
import { PlanPage } from './PlanPage';
import { listFurniture } from './furniture/api';
import { FurniturePage } from './furniture/FurniturePage';
import type { Furniture } from './furniture/types';

type Tab = 'plan' | 'furniture';
const TABS: { id: Tab; label: string }[] = [{ id: 'plan', label: '평면도' }, { id: 'furniture', label: '가구' }];

const tabFromHash = (): Tab => (window.location.hash === '#furniture' ? 'furniture' : 'plan');

export function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  // 가구 목록은 두 화면이 같이 쓴다: 가구 탭에서 등록하고, 평면도 탭에서 방에 놓는다.
  const [furniture, setFurniture] = useState<Furniture[] | null>(null);
  const [furnitureError, setFurnitureError] = useState('');

  const loadFurniture = useCallback(() => {
    setFurnitureError('');
    listFurniture()
      .then(setFurniture)
      .catch((e) => setFurnitureError(e instanceof ApiError ? e.message : '가구 목록을 불러오지 못했습니다.'));
  }, []);
  useEffect(loadFurniture, [loadFurniture]);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = (next: Tab) => {
    setTab(next);
    window.history.replaceState(null, '', next === 'plan' ? window.location.pathname : `#${next}`);
  };

  // 두 화면을 모두 띄워 두고 안 보이는 쪽만 숨긴다. 탭을 오가도 작업 내용이 남는다.
  return (
    <div className="shell">
      <nav className="nav">
        <h1>공간 배치</h1>
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => go(t.id)}>{t.label}</button>
          ))}
        </div>
      </nav>
      <div className="page" role="tabpanel" hidden={tab !== 'plan'}>
        <PlanPage active={tab === 'plan'} furniture={furniture} />
      </div>
      <div className="page" role="tabpanel" hidden={tab !== 'furniture'}>
        <FurniturePage active={tab === 'furniture'} items={furniture} setItems={setFurniture} loadError={furnitureError} onReload={loadFurniture} />
      </div>
    </div>
  );
}
