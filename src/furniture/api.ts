import { request } from '../api';
import type { Dims, Furniture } from './types';

export const listFurniture = () => request<Furniture[]>('/api/furniture');

/** 사진(PNG, base64)을 올려 새 가구를 만든다. 서버가 누끼를 따서 돌려준다. */
export const createFurniture = (photo: string) => request<Furniture>('/api/furniture', 'POST', { photo });

/** 3D 모델을 만든다. dims가 null이면 사진에서 읽거나 추정한다. */
export const generateFurniture = (id: string, dims: Dims | null, note: string) =>
  request<Furniture>(`/api/furniture/${id}/generate`, 'POST', { dims, note });

export const updateFurniture = (id: string, patch: Partial<Pick<Furniture, 'name' | 'dims' | 'note' | 'display'>>) =>
  request<Furniture>(`/api/furniture/${id}`, 'PATCH', patch);

export const deleteFurniture = (id: string) => request<{ ok: true }>(`/api/furniture/${id}`, 'DELETE');

export const cutoutUrl = (id: string) => `/api/furniture/${id}/cutout.png`;
export const photoUrl = (id: string) => `/api/furniture/${id}/photo.png`;
