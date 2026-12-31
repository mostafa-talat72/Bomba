import { apiClient } from './client';
import type { ApiResponse } from './types';

export interface CustomerStats {
  orders: number;
  totalSpent: number;
  avg: number;
  lastOrderAt: string | null;
}

export interface DirectoryCustomer {
  _id: string;
  phone: string;
  phoneDigits: string;
  customerName: string | null;
  address: string | null;
  orderCount: number;
  updatedAt: string;
  createdAt: string;
  stats: CustomerStats;
}

export interface DirectorySummary {
  customers: number;
  orders: number;
  revenue: number;
  avg: number;
}

export interface DirectoryResponse {
  data: DirectoryCustomer[];
  total: number;
  page: number;
  pages: number;
  summary: DirectorySummary;
}

async function getDirectory(params: {
  page?: number;
  limit?: number;
  search?: string;
  menuSectionIds?: string[];
  menuCategoryIds?: string[];
  menuItemIds?: string[];
}): Promise<ApiResponse<DirectoryResponse>> {
  const searchParams = new URLSearchParams();
  if (params.page) searchParams.append('page', String(params.page));
  if (params.limit) searchParams.append('limit', String(params.limit));
  if (params.search) searchParams.append('search', params.search);
  if (params.menuSectionIds?.length) searchParams.append('menuSectionIds', params.menuSectionIds.join(','));
  if (params.menuCategoryIds?.length) searchParams.append('menuCategoryIds', params.menuCategoryIds.join(','));
  if (params.menuItemIds?.length) searchParams.append('menuItemIds', params.menuItemIds.join(','));

  return apiClient.request(`/delivery-customers/directory?${searchParams.toString()}`);
}

async function createCustomer(data: {
  phone: string;
  customerName?: string;
  address?: string;
}): Promise<ApiResponse<DirectoryCustomer>> {
  return apiClient.request('/delivery-customers', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

async function updateCustomer(
  id: string,
  data: { phone?: string; customerName?: string; address?: string }
): Promise<ApiResponse<DirectoryCustomer>> {
  return apiClient.request(`/delivery-customers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

async function deleteCustomer(id: string): Promise<ApiResponse<null>> {
  return apiClient.request(`/delivery-customers/${id}`, {
    method: 'DELETE',
  });
}

// تنزيل دليل العملاء كملف PDF أو Excel (بنفس فلتر البحث والمنيو المعروضَين).
async function exportCustomers(
  format: 'pdf' | 'xlsx',
  search?: string,
  menu?: { menuSectionIds?: string[]; menuCategoryIds?: string[]; menuItemIds?: string[] }
): Promise<Blob> {
  const searchParams = new URLSearchParams();
  if (search) searchParams.append('search', search);
  if (menu?.menuSectionIds?.length) searchParams.append('menuSectionIds', menu.menuSectionIds.join(','));
  if (menu?.menuCategoryIds?.length) searchParams.append('menuCategoryIds', menu.menuCategoryIds.join(','));
  if (menu?.menuItemIds?.length) searchParams.append('menuItemIds', menu.menuItemIds.join(','));
  const kind = format === 'pdf' ? 'pdf' : 'excel';

  const response = await fetch(
    `${apiClient.baseURL}/delivery-customers/export/${kind}?${searchParams.toString()}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiClient.getToken()}`,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
      cache: 'no-store',
    }
  );

  if (!response.ok) {
    let message = '';
    try {
      const data = await response.json();
      message = data?.message || data?.error || '';
    } catch {
      // الرد ليس JSON — نستخدم الرسالة العامة أدناه.
    }
    throw new Error(message || `فشل تصدير الملف (${response.status})`);
  }

  return response.blob();
}

export const customersApi = {
  getDirectory,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  exportCustomers,
};
