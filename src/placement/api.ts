import { request } from '../api';
import type { ProjectInfo, ProjectState } from './types';

/** 저장된 작업 목록과, 앱을 열 때 처음 뜨는 작업(없으면 null). */
export const listProjects = () => request<{ current: string | null; projects: ProjectInfo[] }>('/api/project');

export const loadProject = (id: string) => request<ProjectState>(`/api/project/${id}`);

/** 상태를 저장한다. plan(PNG, base64)은 새 작업을 처음 저장할 때 함께 보낸다. */
export const saveProject = (id: string, state: ProjectState, plan?: string) => request<{ ok: true }>(`/api/project/${id}`, 'PUT', { state, plan });

/** 앱을 열 때 처음 뜰 작업으로 정한다. */
export const setCurrentProject = (id: string) => request<{ ok: true }>('/api/project/current', 'PUT', { id });

export const deleteProject = (id: string) => request<{ ok: true }>(`/api/project/${id}`, 'DELETE');

export const planUrl = (id: string) => `/api/project/${id}/plan.png`;
