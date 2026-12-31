import { useState, useEffect, useCallback, useMemo, ReactNode } from 'react';
import { TrendingUp, TrendingDown, ArrowUp, ArrowDown, DollarSign, Users, ShoppingCart, Download, Printer, RefreshCw, Gamepad2, Monitor, Clock, Target, Filter, ChevronDown, BarChart3, Eye, EyeOff } from 'lucide-react';
import { format, addDays, startOfDay, endOfDay, startOfMonth, endOfMonth, startOfYear, endOfYear } from 'date-fns';
import { ar, enUS, fr } from 'date-fns/locale';
import { DatePicker, ConfigProvider } from 'antd';
import LocalizedTimePicker from '../components/common/LocalizedTimePicker';
import arEG from 'antd/locale/ar_EG';
import enUS_antd from 'antd/locale/en_US';
import frFR from 'antd/locale/fr_FR';
import dayjs, { Dayjs } from 'dayjs';
import { workdayRange, getOrgWallDate } from '../utils/workday';
import { safeGetJSON } from '../utils/safeStorage';
import 'dayjs/locale/ar';
import 'dayjs/locale/en';
import 'dayjs/locale/fr';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell } from 'recharts';
import { FileDown, FileSpreadsheet } from 'lucide-react';
import { api } from '../services/api';
import { useTranslation } from 'react-i18next';
import { formatDecimal, formatCurrency as formatCurrencyUtil, replaceAMPM } from '../utils/formatters';
import { useCurrency } from '../hooks/useCurrency';
import { canExportReports, canEditDateFilters, getMaxDateRangeDays, isDateRangeAllowed } from '../utils/permissionHelper';
import { useOrganization } from '../context/OrganizationContext';
import { PaymentsByMethodCards, DrawerBreakdownCards, DeliveryFeesCards } from '../components/reports/PaymentsByMethodCards';

type ReportExportType = 'sales' | 'financial' | 'sessions' | 'inventory' | 'peakHours' | 'staffPerformance' | 'all';

const REPORT_EXPORT_NAMES: Record<ReportExportType, string> = {
  sales: 'تقرير-المبيعات',
  financial: 'التقرير-المالي',
  sessions: 'تقرير-الجلسات',
  inventory: 'تقرير-المخزون',
  peakHours: 'تقرير-ساعات-الذروة',
  staffPerformance: 'تقرير-أداء-الموظفين',
  all: 'التقرير-الشامل',
};

// Configure dayjs
dayjs.extend(customParseFormat);

// Type definitions
interface SalesReportData {
  totalRevenue?: number;
  totalOrders?: number;
  revenueByType?: {
    playstation?: number;
    computer?: number;
    cafe?: number;
  };
  topProductsBySection?: ProductSalesBySection[];
  peakHours?: PeakHoursData;
  staffPerformance?: StaffPerformance[];
  comparison?: {
    revenue?: ComparisonData;
    orders?: ComparisonData;
    avgOrderValue?: ComparisonData;
  };
}

interface SessionsReportData {
  totalSessions?: number;
  playstation?: SessionsData['playstation'];
  computer?: SessionsData['computer'];
  comparison?: {
    sessions?: ComparisonData;
  };
}

interface ReportData {
  sales: SalesReportData | null;
  sessions: SessionsReportData | null;
  inventory: Record<string, unknown> | null;
  financial: Record<string, unknown> | null;
}

interface RevenueCardProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  value: number;
  total: number;
  color: string;
  i18n: any;
  t: any;
}

interface ReportSectionProps {
  title: string;
  onExportExcel: () => void;
  onExportPDF: () => void;
  children: ReactNode;
  t: any;
}

interface FinancialStatProps {
  label: string;
  value: string | number;
  color: string;
  showWarning?: boolean;
}

interface ProductSalesBySection {
  sectionName: string;
  sectionId: string;
  products: Array<{
    name: string;
    variant?: string;
    quantity: number;
    revenue: number;
  }>;
  totalRevenue: number;
  totalQuantity: number;
}

interface SessionsData {
  playstation: {
    totalSessions: number;
    totalRevenue: number;
    avgDuration: string | number;
    avgRevenue: string | number;
    deviceUsage: Array<{
      deviceName: string;
      sessionsCount: number;
      revenue: number;
      usageRate: string | number;
      totalDuration: number;
    }>;
    controllerDistribution: {
      single: number;
      dual: number;
      triple: number;
      quad: number;
    };
  };
  computer: {
    totalSessions: number;
    totalRevenue: number;
    avgDuration: string | number;
    avgRevenue: string | number;
    deviceUsage: Array<{
      deviceName: string;
      sessionsCount: number;
      revenue: number;
      usageRate: string | number;
      totalDuration: number;
    }>;
  };
}

interface ComparisonData {
  current: number;
  previous: number;
  change: number;
  changePercent: number;
}

interface StatCardWithComparisonProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  current: number;
  comparison?: ComparisonData | null;
  color: string;
  formatValue?: (value: number) => string;
  t: any;
}

interface PeakHoursData {
  hourlyData: Array<{
    hour: number;
    sales: number;
    sessions: number;
    revenue: number;
  }>;
  peakHours: number[];
}

interface StaffPerformance {
  staffId: string;
  staffName: string;
  ordersCount: number;
  sessionsCount: number;
  totalRevenue: number;
  avgOrderValue: number;
}

interface BasicStats {
  revenue: number;
  orders: number;
  avgOrderValue: number;
  sessions: number;
}

interface RevenueBreakdown {
  playstation: number;
  computer: number;
  cafe: number;
}

import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';

// TopProductsBySection Component
const TopProductsBySection = ({ data, t, i18n, formatCurrency }: { data: ProductSalesBySection[], t: any, i18n: any, formatCurrency: (amount: number) => string }) => {
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());

  const toggleSection = (sectionId: string) => {
    setExpandedSections(prev => {
      const newSet = new Set(prev);
      if (newSet.has(sectionId)) {
        newSet.delete(sectionId);
      } else {
        newSet.add(sectionId);
      }
      return newSet;
    });
  };

  if (!data || data.length === 0) {
    return (
      <div className="text-center py-12">
        <ShoppingCart className="w-16 h-16 text-gray-300 dark:text-gray-600 mx-auto mb-4" />
        <p className="text-gray-500 dark:text-gray-400 text-lg font-medium">
          {t('reports.labels.noSalesData')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {data.map(section => (
        <div 
          key={section.sectionId} 
          className="border-2 border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden transition-all duration-200 hover:shadow-lg hover:border-orange-300 dark:hover:border-orange-700"
        >
          <div 
            className="flex justify-between items-center p-5 cursor-pointer bg-gradient-to-r from-gray-50 to-gray-100 dark:from-gray-700/50 dark:to-gray-700/30 hover:from-gray-100 hover:to-gray-50 dark:hover:from-gray-700 dark:hover:to-gray-700/50 transition-all"
            onClick={() => toggleSection(section.sectionId)}
          >
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center transition-transform duration-200 ${
                expandedSections.has(section.sectionId) ? 'rotate-180' : ''
              }`}>
                <ChevronDown className="w-5 h-5 text-orange-600 dark:text-orange-400" />
              </div>
              <h4 className="text-xl font-bold text-gray-900 dark:text-gray-100">
                {section.sectionName}
              </h4>
            </div>
            <div className="flex items-center gap-8">
              <div className="text-right">
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-1">{t('reports.labels.totalQuantity')}</p>
                <p className="text-xl font-bold text-blue-600 dark:text-blue-400">
                  {formatDecimal(section.totalQuantity, i18n.language)} {t('reports.labels.pieces')}
                </p>
              </div>
                <div className="text-right">
                  <p className="text-sm text-gray-500 dark:text-gray-400 mb-1">{t('reports.labels.totalRevenue')}</p>
                  <div className="text-right">
                    {(section as any).totalDiscount > 0 && (
                      <p className="text-sm text-purple-500 dark:text-purple-400 line-through">{formatCurrency(section.totalRevenue)}</p>
                    )}
                    <p className="text-xl font-bold text-green-600 dark:text-green-400">
                      {formatCurrency(section.totalRevenue - ((section as any).totalDiscount || 0))}
                    </p>
                    {(section as any).totalDiscount > 0 && (
                      <p className="text-xs text-purple-600 dark:text-purple-400 font-bold">خصم: -{formatCurrency((section as any).totalDiscount)}</p>
                    )}
                  </div>
                </div>
            </div>
          </div>
          
          {expandedSections.has(section.sectionId) && (
            <div className="p-5 bg-white dark:bg-gray-800 border-t-2 border-gray-200 dark:border-gray-700">
              {section.products && section.products.length > 0 ? (
                <div className="space-y-3">
                  {section.products.map((product, index) => {
                    const variant = (product as any).variant || '';
                    const variantText = variant && variant !== 'عادي' ? ` (${variant})` : '';
                    const displayName = product.name.includes('(') ? product.name : `${product.name}${variantText}`;
                    const key = `${product.name}|${variant}-${index}`;
                    return (
                    <div 
                      key={key} 
                      className="flex justify-between items-center py-4 px-5 bg-gradient-to-r from-gray-50 to-white dark:from-gray-700/30 dark:to-gray-800 rounded-xl hover:from-orange-50 hover:to-orange-50/50 dark:hover:from-orange-900/20 dark:hover:to-orange-900/10 transition-all duration-200 border border-gray-200 dark:border-gray-700 hover:border-orange-300 dark:hover:border-orange-700"
                    >
                      <div className="flex items-center gap-4">
                        <span className="flex items-center justify-center w-8 h-8 rounded-xl bg-gradient-to-br from-orange-500 to-orange-600 text-white text-sm font-bold shadow-md">
                          {formatDecimal(index + 1, i18n.language)}
                        </span>
                        <span className="text-base font-semibold text-gray-800 dark:text-gray-200">
                          {displayName}
                        </span>
                      </div>
                      <div className="flex items-center gap-8">
                        <div className="text-right">
                          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{t('reports.labels.quantity')}</p>
                          <p className="text-lg font-bold text-blue-600 dark:text-blue-400">
                            {formatDecimal(product.quantity, i18n.language)} {t('reports.labels.pieces')}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{t('reports.labels.revenue')}</p>
                          <p className="text-lg font-bold text-green-600 dark:text-green-400">
                            {formatCurrency(product.revenue)}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                  })}
                </div>
              ) : (
                <p className="text-gray-500 dark:text-gray-400 text-center py-4">
                  {t('reports.labels.noSalesInSection')}
                </p>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

// PlayStation Sessions Report Component
const PlayStationSessionsReport = ({ data, t, i18n, formatCurrency }: { data: SessionsData['playstation'] | null, t: any, i18n: any, formatCurrency: (amount: number) => string }) => {
  if (!data) {
    return (
      <div className="text-center py-8">
        <Gamepad2 className="w-12 h-12 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
        <p className="text-gray-500 dark:text-gray-400">
          {t('reports.labels.noDataAvailable')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Statistics Cards */}
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-blue-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Gamepad2 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.sessionsCount')}</p>
          <p className="text-2xl font-bold text-blue-600 dark:text-blue-400">
            {formatDecimal(data.totalSessions, i18n.language)}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-green-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <DollarSign className="w-5 h-5 text-green-600 dark:text-green-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.revenue')}</p>
          <p className="text-xl font-bold text-green-600 dark:text-green-400">
            {formatCurrency(data.totalRevenue)}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-purple-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Clock className="w-5 h-5 text-purple-600 dark:text-purple-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgDuration')}</p>
          <p className="text-xl font-bold text-purple-600 dark:text-purple-400">
            {formatDecimal(Number(data.avgDuration), i18n.language)} {t('reports.labels.hours')}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-orange-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Target className="w-5 h-5 text-orange-600 dark:text-orange-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgRevenue')}</p>
          <p className="text-xl font-bold text-orange-600 dark:text-orange-400">
            {formatCurrency(Number(data.avgRevenue))}
          </p>
        </div>
      </div>

      {/* Controller Distribution */}
      {data.controllerDistribution && (
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 border border-blue-200 dark:border-gray-600">
          <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3 flex items-center gap-2">
            <Gamepad2 className="w-4 h-4 text-blue-500" />
            {t('reports.labels.controllerDistribution')}
          </h5>
          <div className="grid grid-cols-4 gap-3">
            <div className="text-center p-3 bg-blue-50 dark:bg-gray-700 rounded-lg">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.controllers.single')}</p>
              <p className="text-xl font-bold text-blue-600 dark:text-blue-400">
                {formatDecimal(data.controllerDistribution.single, i18n.language)}
              </p>
            </div>
            <div className="text-center p-3 bg-indigo-50 dark:bg-gray-700 rounded-lg">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.controllers.dual')}</p>
              <p className="text-xl font-bold text-indigo-600 dark:text-indigo-400">
                {formatDecimal(data.controllerDistribution.dual, i18n.language)}
              </p>
            </div>
            <div className="text-center p-3 bg-purple-50 dark:bg-gray-700 rounded-lg">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.controllers.triple')}</p>
              <p className="text-xl font-bold text-purple-600 dark:text-purple-400">
                {formatDecimal(data.controllerDistribution.triple, i18n.language)}
              </p>
            </div>
            <div className="text-center p-3 bg-orange-50 dark:bg-gray-700 rounded-lg">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.controllers.quad')}</p>
              <p className="text-xl font-bold text-orange-600 dark:text-orange-400">
                {formatDecimal(data.controllerDistribution.quad, i18n.language)}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Device Usage */}
      {data.deviceUsage && data.deviceUsage.length > 0 && (
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 border border-blue-200 dark:border-gray-600">
          <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3 flex items-center gap-2">
            <Monitor className="w-4 h-4 text-blue-500" />
            {t('reports.labels.mostUsedDevices')}
          </h5>
          <div className="space-y-2">
            {data.deviceUsage.slice(0, 5).map((device, index) => (
              <div 
                key={device.deviceName} 
                className="flex justify-between items-center py-2 px-3 bg-gray-50 dark:bg-gray-700 rounded-lg hover:bg-blue-50 dark:hover:bg-gray-600 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <span className="flex items-center justify-center w-6 h-6 rounded-lg bg-blue-500 text-white text-xs font-bold">
                    {formatDecimal(index + 1, i18n.language)}
                  </span>
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
                    {device.deviceName}
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <p className="text-xs text-gray-500 dark:text-gray-400">{t('reports.labels.sessions')}</p>
                    <p className="text-sm font-bold text-gray-900 dark:text-gray-100">
                      {formatDecimal(device.sessionsCount, i18n.language)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-gray-500 dark:text-gray-400">{t('reports.labels.revenue')}</p>
                    <p className="text-sm font-bold text-green-600 dark:text-green-400">
                      {formatCurrency(device.revenue)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// Computer Sessions Report Component
const ComputerSessionsReport = ({ data, t, i18n, formatCurrency }: { data: SessionsData['computer'] | null, t: any, i18n: any, formatCurrency: (amount: number) => string }) => {
  if (!data) {
    return (
      <div className="text-center py-8">
        <Monitor className="w-12 h-12 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
        <p className="text-gray-500 dark:text-gray-400">
          {t('reports.labels.noDataAvailable')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Statistics Cards */}
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-green-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Monitor className="w-5 h-5 text-green-600 dark:text-green-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.sessionsCount')}</p>
          <p className="text-2xl font-bold text-green-600 dark:text-green-400">
            {formatDecimal(data.totalSessions, i18n.language)}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-blue-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <DollarSign className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.revenue')}</p>
          <p className="text-xl font-bold text-blue-600 dark:text-blue-400">
            {formatCurrency(data.totalRevenue)}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-purple-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Clock className="w-5 h-5 text-purple-600 dark:text-purple-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgDuration')}</p>
          <p className="text-xl font-bold text-purple-600 dark:text-purple-400">
            {formatDecimal(Number(data.avgDuration), i18n.language)} {t('reports.labels.hours')}
          </p>
        </div>
        
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center border border-orange-200 dark:border-gray-600">
          <div className="flex items-center justify-center mb-2">
            <Target className="w-5 h-5 text-orange-600 dark:text-orange-400" />
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgRevenue')}</p>
          <p className="text-xl font-bold text-orange-600 dark:text-orange-400">
            {formatCurrency(Number(data.avgRevenue))}
          </p>
        </div>
      </div>

      {/* Device Usage */}
      {data.deviceUsage && data.deviceUsage.length > 0 && (
        <div className="bg-white dark:bg-gray-800 rounded-lg p-4 border border-green-200 dark:border-gray-600">
          <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3 flex items-center gap-2">
            <Monitor className="w-4 h-4 text-green-500" />
            {t('reports.labels.mostUsedDevices')}
          </h5>
          <div className="space-y-2">
            {data.deviceUsage.slice(0, 5).map((device, index) => (
              <div 
                key={device.deviceName} 
                className="flex justify-between items-center py-2 px-3 bg-gray-50 dark:bg-gray-700 rounded-lg hover:bg-green-50 dark:hover:bg-gray-600 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <span className="flex items-center justify-center w-6 h-6 rounded-lg bg-green-500 text-white text-xs font-bold">
                    {formatDecimal(index + 1, i18n.language)}
                  </span>
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
                    {device.deviceName}
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <p className="text-xs text-gray-500 dark:text-gray-400">{t('reports.labels.sessions')}</p>
                    <p className="text-sm font-bold text-gray-900 dark:text-gray-100">
                      {formatDecimal(device.sessionsCount, i18n.language)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-gray-500 dark:text-gray-400">{t('reports.labels.revenue')}</p>
                    <p className="text-sm font-bold text-green-600 dark:text-green-400">
                      {formatCurrency(device.revenue)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// StatCardWithComparison Component
const StatCardWithComparison = ({ 
  icon: Icon, 
  title, 
  current, 
  comparison,
  color,
  formatValue = (val) => val.toString(),
  t
}: StatCardWithComparisonProps) => {
  const isIncrease = comparison ? comparison.change >= 0 : null;
  const hasComparison = comparison && comparison.previous !== undefined;

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-5 hover:shadow-md transition-all duration-200">
      <div className="flex items-center gap-4 mb-3">
        <div className={`rounded-full p-3 bg-${color}-100 dark:bg-gray-700`}>
          <Icon className={`h-6 w-6 text-${color}-600 dark:text-${color}-400`} />
        </div>
        <div className="flex-1">
          <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400">{title}</h3>
          <p className="text-2xl font-bold text-gray-900 dark:text-gray-100 mt-1">
            {formatValue(current)}
          </p>
        </div>
      </div>
      
      {hasComparison ? (
        <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
          <div className={`flex items-center gap-2 text-sm ${
            isIncrease 
              ? 'text-green-600 dark:text-green-400' 
              : 'text-red-600 dark:text-red-400'
          }`}>
            {isIncrease ? (
              <>
                <ArrowUp className="w-4 h-4" />
                <TrendingUp className="w-4 h-4" />
              </>
            ) : (
              <>
                <ArrowDown className="w-4 h-4" />
                <TrendingDown className="w-4 h-4" />
              </>
            )}
            <span className="font-bold">
              {Math.abs(comparison.changePercent).toFixed(1)}%
            </span>
            <span className="text-gray-500 dark:text-gray-400 text-xs">
              {t('reports.labels.vsLastPeriod')}
            </span>
          </div>
          <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {t('reports.labels.previousPeriod')} {formatValue(comparison.previous)}
          </div>
        </div>
      ) : (
        <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
            {t('reports.labels.noComparisonData')}
          </p>
        </div>
      )}
    </div>
  );
};

// PeakHoursChart Component
const PeakHoursChart = ({ data, t, i18n, formatCurrency }: { data: PeakHoursData | null, t: any, i18n: any, formatCurrency: (amount: number) => string }) => {
  const [viewMode, setViewMode] = useState<'sales' | 'sessions'>('sales');

  if (!data || !data.hourlyData || data.hourlyData.length === 0) {
    return (
      <p className="text-gray-500 dark:text-gray-400 text-center py-4">
        {t('reports.labels.noDataAvailable')}
      </p>
    );
  }

  // Format hour for display (12-hour format with AM/PM)
  const formatHour = (hour: number) => {
    if (hour === 0) return `12 ${t('reports.timeLabels.am')}`;
    if (hour === 12) return `12 ${t('reports.timeLabels.pm')}`;
    if (hour < 12) return `${hour} ${t('reports.timeLabels.am')}`;
    return `${hour - 12} ${t('reports.timeLabels.pm')}`;
  };

  // Prepare chart data with formatted hours
  const chartData = data.hourlyData.map(item => ({
    ...item,
    hourLabel: formatHour(item.hour),
    isPeak: data.peakHours.includes(item.hour)
  }));

  // Custom tooltip
  const CustomTooltip = ({ active, payload }: { active?: boolean; payload?: Array<{ value: number; payload: { hourLabel: string; isPeak: boolean; revenue: number; sales: number; sessions: number } }> }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-white dark:bg-gray-800 p-3 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700">
          <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
            {data.hourLabel}
            {data.isPeak && (
              <span className="mr-2 text-xs bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400 px-2 py-0.5 rounded-full">
                {t('reports.labels.peak')}
              </span>
            )}
          </p>
          <div className="space-y-1 text-xs">
            <p className="text-gray-600 dark:text-gray-400">
              {t('reports.labels.revenue')}: <span className="font-bold text-green-600 dark:text-green-400">{formatCurrency(data.revenue)}</span>
            </p>
            <p className="text-gray-600 dark:text-gray-400">
              {t('reports.labels.sales')}: <span className="font-bold text-blue-600 dark:text-blue-400">{formatDecimal(data.sales, i18n.language)}</span>
            </p>
            <p className="text-gray-600 dark:text-gray-400">
              {t('reports.labels.sessions')}: <span className="font-bold text-purple-600 dark:text-purple-400">{formatDecimal(data.sessions, i18n.language)}</span>
            </p>
          </div>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="space-y-4">
      {/* View Mode Toggle */}
      <div className="flex justify-between items-center">
        <h5 className="text-md font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-orange-500" />
          {t('reports.peakHours')}
        </h5>
        <div className="flex gap-2 bg-gray-100 dark:bg-gray-700 rounded-lg p-1">
          <button
            onClick={() => setViewMode('sales')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
              viewMode === 'sales'
                ? 'bg-white dark:bg-gray-600 text-orange-600 dark:text-orange-400 shadow-sm'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            }`}
          >
            {t('reports.labels.sales')}
          </button>
          <button
            onClick={() => setViewMode('sessions')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
              viewMode === 'sessions'
                ? 'bg-white dark:bg-gray-600 text-orange-600 dark:text-orange-400 shadow-sm'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            }`}
          >
            {t('reports.labels.sessions')}
          </button>
        </div>
      </div>

      {/* Peak Hours Summary */}
      <div className="bg-orange-50 dark:bg-gray-700/30 rounded-lg p-4 border border-orange-100 dark:border-gray-600">
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
          {t('reports.labels.peakHoursTop3')}
        </p>
        <div className="flex flex-wrap gap-2">
          {data.peakHours.map(hour => (
            <span
              key={hour}
              className="px-3 py-1 bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400 rounded-full text-sm font-medium"
            >
              {formatHour(hour)}
            </span>
          ))}
        </div>
      </div>

      {/* Bar Chart */}
      <div className="h-80 w-full min-h-[320px]">
        <ResponsiveContainer width="100%" height="100%" minHeight={320}>
          <BarChart
            data={chartData}
            margin={{ top: 20, right: 30, left: 20, bottom: 60 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.2} />
            <XAxis
              dataKey="hourLabel"
              angle={-45}
              textAnchor="end"
              height={80}
              tick={{ fill: '#6b7280', fontSize: 12 }}
            />
            <YAxis
              tick={{ fill: '#6b7280', fontSize: 12 }}
              label={{
                value: viewMode === 'sales' ? t('reports.chartLabels.salesCount') : t('reports.chartLabels.sessionsCount'),
                angle: -90,
                position: 'insideLeft',
                style: { fill: '#6b7280', fontSize: 12 }
              }}
            />
            <Tooltip content={<CustomTooltip />} />
            <Legend
              wrapperStyle={{ paddingTop: '20px' }}
              formatter={(value) => (
                <span className="text-gray-700 dark:text-gray-300">
                  {value === 'value' ? (viewMode === 'sales' ? t('reports.chartLabels.salesLabel') : t('reports.chartLabels.sessionsLabel')) : value}
                </span>
              )}
            />
            <Bar
              dataKey={viewMode}
              radius={[8, 8, 0, 0]}
            >
              {chartData.map((entry, index) => (
                <Cell
                  key={`cell-${index}`}
                  fill={entry.isPeak ? '#f97316' : '#3b82f6'}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Average Revenue per Hour */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 mt-4">
        <div className="bg-blue-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgRevenuePerHour')}</p>
          <p className="text-xl font-bold text-blue-600 dark:text-blue-400">
            {formatCurrency(
              data.hourlyData.reduce((sum, item) => sum + item.revenue, 0) / data.hourlyData.length
            )}
          </p>
        </div>
        <div className="bg-green-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgSalesPerHour')}</p>
          <p className="text-xl font-bold text-green-600 dark:text-green-400">
            {formatDecimal(
              data.hourlyData.reduce((sum, item) => sum + item.sales, 0) / data.hourlyData.length,
              i18n.language
            )}
          </p>
        </div>
        <div className="bg-purple-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.avgSessionsPerHour')}</p>
          <p className="text-xl font-bold text-purple-600 dark:text-purple-400">
            {formatDecimal(
              data.hourlyData.reduce((sum, item) => sum + item.sessions, 0) / data.hourlyData.length,
              i18n.language
            )}
          </p>
        </div>
      </div>
    </div>
  );
};

// StaffPerformanceTable Component
const StaffPerformanceTable = ({ data, t, i18n, formatCurrency }: { data: StaffPerformance[] | null, t: any, i18n: any, formatCurrency: (amount: number) => string }) => {
  if (!data || data.length === 0) {
    return (
      <p className="text-gray-500 dark:text-gray-400 text-center py-4">
        {t('reports.labels.noDataAvailable')}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-700">
              <th className="text-right py-3 px-4 text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('reports.labels.staff')}
              </th>
              <th className="text-center py-3 px-4 text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('reports.labels.ordersCount')}
              </th>
              <th className="text-center py-3 px-4 text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('reports.labels.sessionsCount')}
              </th>
              <th className="text-center py-3 px-4 text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('reports.labels.totalRevenue')}
              </th>
              <th className="text-center py-3 px-4 text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('reports.labels.avgOrderValue')}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((staff, index) => (
              <tr 
                key={staff.staffId}
                className="border-b border-gray-100 dark:border-gray-700/50 hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors"
              >
                <td className="py-3 px-4">
                  <div className="flex items-center gap-3">
                    <span className="flex items-center justify-center w-8 h-8 rounded-full bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400 text-sm font-bold">
                      {index + 1}
                    </span>
                    <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      {staff.staffName}
                    </span>
                  </div>
                </td>
                <td className="py-3 px-4 text-center">
                  <span className="text-sm font-bold text-blue-600 dark:text-blue-400">
                    {formatDecimal(staff.ordersCount, i18n.language)}
                  </span>
                </td>
                <td className="py-3 px-4 text-center">
                  <span className="text-sm font-bold text-purple-600 dark:text-purple-400">
                    {formatDecimal(staff.sessionsCount, i18n.language)}
                  </span>
                </td>
                <td className="py-3 px-4 text-center">
                  <span className="text-sm font-bold text-green-600 dark:text-green-400">
                    {formatCurrency(staff.totalRevenue)}
                  </span>
                </td>
                <td className="py-3 px-4 text-center">
                  <span className="text-sm font-bold text-orange-600 dark:text-orange-400">
                    {formatCurrency(staff.avgOrderValue)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Summary Statistics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
        <div className="bg-blue-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.totalOrders')}</p>
          <p className="text-xl font-bold text-blue-600 dark:text-blue-400">
            {formatDecimal(data.reduce((sum, staff) => sum + staff.ordersCount, 0), i18n.language)}
          </p>
        </div>
        <div className="bg-purple-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.totalSessions')}</p>
          <p className="text-xl font-bold text-purple-600 dark:text-purple-400">
            {formatDecimal(data.reduce((sum, staff) => sum + staff.sessionsCount, 0), i18n.language)}
          </p>
        </div>
        <div className="bg-green-50 dark:bg-gray-700/30 rounded-lg p-4 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{t('reports.labels.totalRevenue')}</p>
          <p className="text-xl font-bold text-green-600 dark:text-green-400">
            {formatCurrency(data.reduce((sum, staff) => sum + staff.totalRevenue, 0))}
          </p>
        </div>
      </div>
    </div>
  );
};

const Reports = () => {
  const { t, i18n } = useTranslation();
  const { getSalesReport, getSessionsReport, getInventoryReport, getFinancialReport, showNotification } = useApp();
  const { currency: orgCurrency } = useOrganization();

  // Helper function to format currency with organization settings
  const formatCurrency = useCallback((amount: number) => {
    return formatCurrencyUtil(amount, i18n.language, orgCurrency);
  }, [i18n.language, orgCurrency]);

  // Get locale based on current language
  const getDateFnsLocale = () => {
    switch (i18n.language) {
      case 'ar': return ar;
      case 'fr': return fr;
      default: return enUS;
    }
  };

  const getAntdLocale = () => {
    switch (i18n.language) {
      case 'ar': return arEG;
      case 'fr': return frFR;
      default: return enUS_antd;
    }
  };

  // Set dayjs locale based on current language
  useEffect(() => {
    dayjs.locale(i18n.language);
  }, [i18n.language]);

  // تعديل الفلاتر لمن يملك صلاحية تعديل التواريخ (المدير/المالك ضمناً)
  const { user } = useAuth();
  const [exporting, setExporting] = useState<string | null>(null);
  const canEditFilters = canEditDateFilters(user as any);

  // حد أقصى لطول الفترة المختارة حسب المستخدم (مثال: يومان)
  const guardDays = (spanDays: number): boolean => {
    const max = getMaxDateRangeDays(user as any);
    if (max != null && spanDays > max) {
      showNotification(t('common.dateRangeTooLong', 'أقصى مدى مسموح لك: {{days}} يوم', { days: max }), 'warning');
      return false;
    }
    return true;
  };
  const guardRangePair = (s: Dayjs, e: Dayjs): boolean => {
    if (!isDateRangeAllowed(s.toDate(), e.toDate(), user as any)) {
      const max = getMaxDateRangeDays(user as any) ?? 0;
      showNotification(t('common.dateRangeTooLong', 'أقصى مدى مسموح لك: {{days}} يوم', { days: max }), 'warning');
      return false;
    }
    return true;
  };

  // لغير المصرح: فلتر مخصص فقط بتاريخ/وقت 07:00 مثل تقرير الاستهلاك
  const defaultCustomRange: [Dayjs, Dayjs] = (() => {
    const [start, end] = workdayRange();
    return [start, end];
  })();

  // أنواع الفلاتر وحالاتها
  const [filterType, setFilterType] = useState<'period' | 'daily' | 'monthly' | 'yearly' | 'custom'>(() => (canEditFilters ? 'period' : 'custom'));
  const [selectedPeriod, setSelectedPeriod] = useState('today');
  const [customDay, setCustomDay] = useState(() => format(getOrgWallDate(), 'yyyy-MM-dd'));
  const [customMonth, setCustomMonth] = useState(() => format(getOrgWallDate(), 'yyyy-MM'));
  const [customYear, setCustomYear] = useState(() => getOrgWallDate().getFullYear().toString());
  
  // Custom date and time filter states — لغير المصرح مثبتة 07:00→07:00 مثل الاستهلاك
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs]>(() => canEditFilters
    ? [dayjs().set('hour', 0).set('minute', 0).set('second', 0), dayjs().set('hour', 23).set('minute', 59).set('second', 59)]
    : defaultCustomRange);

  const [timeRange, setTimeRange] = useState<[Dayjs, Dayjs]>(() => canEditFilters
    ? [dayjs().set('hour', 0).set('minute', 0), dayjs().set('hour', 23).set('minute', 59)]
    : [defaultCustomRange[0], defaultCustomRange[0]]);

  // Show/hide states for amounts
  const [showRevenue, setShowRevenue] = useState(true);
  const [showProfit, setShowProfit] = useState(true);
  const [showCosts, setShowCosts] = useState(true);

  // الحصول على تاريخ اليوم بتوقيت المنشأة — DST-safe (بدل +2 الثابت الذي يكسر صيفًا)
  const getEgyptTime = useCallback((): Date => {
    return getOrgWallDate();
  }, []);

  // Handle date change while preserving time — محمي لغير المصرح
  const handleDateChange = useCallback((date: Dayjs | null, type: 'start' | 'end') => {
    if (!canEditFilters) return;
    if (!date) return;

    if (type === 'start') {
      const startDate = date
        .set('hour', timeRange[0].hour())
        .set('minute', timeRange[0].minute())
        .set('second', 0)
        .set('millisecond', 0);
      if (!guardRangePair(startDate, dateRange[1])) return;
      setDateRange([startDate, dateRange[1]]);
    } else {
      const endDate = date
        .set('hour', timeRange[1].hour())
        .set('minute', timeRange[1].minute())
        .set('second', 59)
        .set('millisecond', 999);
      if (!guardRangePair(dateRange[0], endDate)) return;
      setDateRange([dateRange[0], endDate]);
    }
  }, [dateRange, timeRange]);

  // تغيير وقت الفلتر (من/إلى) — يطبق على كل أنواع الفلاتر عبر buildFilter
  const handleFilterTimeChange = (time: Dayjs | null, type: 'start' | 'end') => {
    if (!canEditFilters) return;
    if (!time) return;
    if (type === 'start') setTimeRange([time, timeRange[1]]);
    else setTimeRange([timeRange[0], time]);
  };

  // Handle time change while preserving date — محمي لغير المصرح
  const handleTimeChange = useCallback((time: Dayjs | null, type: 'start' | 'end') => {
    if (!canEditFilters) return;
    if (!time) return;

    if (type === 'start') {
      const newStartTime = time;
      const newStartDate = dateRange[0]
        .set('hour', newStartTime.hour())
        .set('minute', newStartTime.minute())
        .set('second', 0)
        .set('millisecond', 0);
      if (!guardRangePair(newStartDate, dateRange[1])) return;
      setTimeRange([newStartTime, timeRange[1]]);
      setDateRange([newStartDate, dateRange[1]]);
    } else {
      const newEndTime = time;
      const newEndDate = dateRange[1]
        .set('hour', newEndTime.hour())
        .set('minute', newEndTime.minute())
        .set('second', 59)
        .set('millisecond', 999);
      if (!guardRangePair(dateRange[0], newEndDate)) return;
      setTimeRange([timeRange[0], newEndTime]);
      setDateRange([dateRange[0], newEndDate]);
    }
  }, [dateRange, timeRange]);

  // تعريف نوع البيانات المستخدمة في الفلاتر
  interface ReportFilter extends Record<string, unknown> {
    startDate: string;
    endDate: string;
    establishmentId?: string;
  }

  const [loading, setLoading] = useState(false);
  const [reports, setReports] = useState<ReportData>({
    sales: null,
    sessions: null,
    inventory: null,
    financial: null
  });

  const buildFilter = useCallback((): ReportFilter => {
    const now = getEgyptTime();
    let startDate: Date;
    let endDate: Date;

    if (filterType === 'custom') {
      // Use custom date and time range
      return {
        startDate: dateRange[0].toISOString(),
        endDate: dateRange[1].toISOString()
      };
    } else if (filterType === 'daily') {
      // تحليل محلي (بلا UTC) ليتوافق مع فضاء ساعة الحائط
      const selectedDay = new Date(customDay + 'T00:00:00');
      startDate = startOfDay(selectedDay);
      endDate = endOfDay(selectedDay);
    } else if (filterType === 'monthly') {
      const [year, month] = customMonth.split('-').map(Number);
      startDate = startOfMonth(new Date(year, month - 1, 1));
      endDate = endOfMonth(new Date(year, month - 1, 1));
    } else if (filterType === 'yearly') {
      const selectedYear = parseInt(customYear);
      startDate = startOfYear(new Date(selectedYear, 0, 1));
      endDate = endOfYear(new Date(selectedYear, 0, 1));
    } else {
      // Handle period filter
      if (selectedPeriod === 'yesterday') {
        const yesterday = addDays(now, -1);
        startDate = startOfDay(yesterday);
        endDate = endOfDay(yesterday);
      } else if (selectedPeriod === 'thisWeek') {
        // بداية الأسبوع (السبت) في الدول العربية
        const dayOfWeek = now.getDay(); // 0 = Sunday, 6 = Saturday
        // حساب عدد الأيام من السبت الماضي
        const daysFromSaturday = dayOfWeek === 6 ? 0 : dayOfWeek + 1;
        startDate = addDays(startOfDay(now), -daysFromSaturday);
        endDate = endOfDay(now);
      } else if (selectedPeriod === 'last7') {
        startDate = startOfDay(addDays(now, -6));
        endDate = now;
      } else if (selectedPeriod === 'last30') {
        startDate = startOfDay(addDays(now, -29));
        endDate = now;
      } else if (selectedPeriod === 'thisMonth') {
        startDate = startOfMonth(now);
        endDate = now;
      } else if (selectedPeriod === 'lastMonth') {
        const firstDayOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        startDate = startOfMonth(firstDayOfLastMonth);
        endDate = endOfMonth(firstDayOfLastMonth);
      } else if (selectedPeriod === 'thisYear') {
        startDate = startOfYear(now);
        endDate = now;
      } else {
        // Default to today
        startDate = startOfDay(now);
        endDate = endOfDay(now);
      }
    }

    // التوقيت من/إلى يطبق على كل الأنواع (المخصص خرج مبكرًا بوقته المدمج) — والمعكوس يعني اليوم الكامل
    {
      const s = new Date(startDate);
      s.setHours(timeRange[0].hour(), timeRange[0].minute(), 0, 0);
      const e = new Date(endDate);
      e.setHours(timeRange[1].hour(), timeRange[1].minute(), 59, 999);
      if (e.getTime() > s.getTime()) {
        startDate = s;
        endDate = e;
      }
    }

    return {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString()
    };
  }, [filterType, selectedPeriod, customDay, customMonth, customYear, getEgyptTime, dateRange, timeRange]);

  const getDateRangeLabel = useCallback(() => {
    const formatDate = (date: Date) => format(date, 'dd/MM/yyyy', { locale: getDateFnsLocale() });

    try {
      const filter = buildFilter();
      const start = new Date(filter.startDate);
      const end = new Date(filter.endDate);

      if (filterType === 'custom') {
        // Format with time for custom filter - use locale explicitly with translated AM/PM
        const startFormatted = replaceAMPM(dateRange[0].locale(i18n.language).format(`dddd، D MMMM YYYY [${t('reports.timeLabels.at')}] hh:mm A`));
        const endFormatted = replaceAMPM(dateRange[1].locale(i18n.language).format(`dddd، D MMMM YYYY [${t('reports.timeLabels.at')}] hh:mm A`));
        return `${t('reports.from')} ${startFormatted} ${t('reports.to')} ${endFormatted}`;
      } else if (filterType === 'daily') {
        return `${t('reports.day')} ${formatDate(start)}`;
      } else if (filterType === 'monthly') {
        return `${t('reports.month')} ${format(start, 'MMMM yyyy', { locale: getDateFnsLocale() })}`;
      } else if (filterType === 'yearly') {
        return `${t('reports.year')} ${start.getFullYear()}`;
      } else {
        if (start.toDateString() === end.toDateString()) {
          return `${t('reports.day')} ${formatDate(start)}`;
        }
        return `${t('reports.from')} ${formatDate(start)} ${t('reports.to')} ${formatDate(end)}`;
      }
    } catch {
      return t('reports.selectDateRange');
    }
  }, [buildFilter, filterType, dateRange, t, getDateFnsLocale, i18n.language]);

  const loadReports = useCallback(async () => {
    const filter = buildFilter();
    try {
      setLoading(true);

      // إضافة معرف المنشأة من بيانات المستخدم الحالي
      const userData = safeGetJSON<any>('user', {});
      const establishmentId = userData.establishmentId || 'default-establishment';

      // إنشاء كائن لجمع النتائج
      const results: ReportData = {
        sales: null,
        sessions: null,
        inventory: null,
        financial: null
      };

      // جلب التقارير بشكل متوازٍ
      const reportsPromises = [
        {
          key: 'sales' as const,
          promise: getSalesReport({ ...filter, establishmentId })
        },
        {
          key: 'sessions' as const,
          promise: getSessionsReport({ ...filter, establishmentId }, undefined)
        },
        {
          key: 'inventory' as const,
          promise: getInventoryReport()
        },
        {
          key: 'financial' as const,
          promise: getFinancialReport({ ...filter, establishmentId })
        }
      ];

      // ⚡ كل الطلبات متوازية فعلاً (كانت تُعالج تسلسلياً رغم بدئها معاً).
      const errors: {key: keyof ReportData, reason: unknown}[] = [];

      const settled = await Promise.all(reportsPromises.map(({ key, promise }) =>
        promise.then(
          (value) => ({ key, ok: true as const, value }),
          (reason: unknown) => ({ key, ok: false as const, reason }),
        )
      ));

      for (const entry of settled) {
        if (entry.ok === false) {
          console.error(`❌ Error loading ${entry.key} report:`, entry.reason);
          errors.push({ key: entry.key, reason: (entry as { key: keyof ReportData; ok: false; reason: unknown }).reason });
          continue;
        }
        const { key, value } = entry;
        if (key === 'sales') {
          results[key] = value as SalesReportData;
        } else if (key === 'sessions') {
          results[key] = value as SessionsReportData;
        } else {
          results[key] = value as Record<string, unknown>;
        }
      }


      // تحديث حالة المكون بالنتائج
      setReports(results);

      // إظهار إشعار في حالة وجود أخطاء
      if (errors.length > 0) {
        showNotification(t('toast.reports.loadedWithErrors', { count: errors.length }), 'warning');
      }

    } catch (error) {
      console.error('Failed to load reports:', error);
      showNotification(t('reports.errors.loadReports'), 'error');
    } finally {
      setLoading(false);
    }
  }, [buildFilter, getSalesReport, getSessionsReport, getInventoryReport, getFinancialReport, showNotification]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  // Memoize calculations for better performance
  const basicStats = useMemo((): BasicStats => {
    if (!reports.sales) return { revenue: 0, orders: 0, avgOrderValue: 0, sessions: 0 };

    const revenue = reports.sales.totalRevenue || 0;
    const orders = reports.sales.totalOrders || 0;
    const sessions = reports.sessions?.totalSessions || 0;
    // التعريف المعتمد: متوسط قيمة المعاملة (طلب/جلسة) — من السيرفر مباشرة
    const transactions = orders + sessions;
    const avgOrderValue = (reports.sales as any).avgOrderValue
      ?? (transactions > 0 ? revenue / transactions : 0);

    return { revenue, orders, avgOrderValue, sessions };
  }, [reports.sales, reports.sessions]);

  const reportDiscounts = useMemo(() => {
    if (!reports.sales) return { fixedDiscount: 0, manualDiscount: 0, totalDiscounts: 0 };
    return (reports.sales as { discounts?: { fixedDiscount: number; manualDiscount: number; totalDiscounts: number } }).discounts || { fixedDiscount: 0, manualDiscount: 0, totalDiscounts: 0 };
  }, [reports.sales]);

  const revenueBreakdown = useMemo((): RevenueBreakdown => {
    if (!reports.sales) return { playstation: 0, computer: 0, cafe: 0 };

    return {
      playstation: reports.sales.revenueByType?.playstation || 0,
      computer: reports.sales.revenueByType?.computer || 0,
      cafe: reports.sales.revenueByType?.cafe || 0
    };
  }, [reports.sales]);

  const netProfit = useMemo((): number => {
    if (!reports.financial) return 0;
    const financial = reports.financial as {
      profit?: number;
      summary?: { netProfit?: number };
    };
    const value = financial?.summary?.netProfit || financial?.profit || 0;
    return value;
  }, [reports.financial]);

  const profitMargin = useMemo((): number => {
    if (!reports.financial) return 0;
    const financial = reports.financial as {
      summary?: { profitMargin?: number };
      profitMargin?: number;
    };
    const value = financial?.summary?.profitMargin || financial?.profitMargin || 0;
    return value;
  }, [reports.financial]);

  const totalTransactions = useMemo((): number => {
    if (!reports.financial) return 0;
    const financial = reports.financial as {
      summary?: { totalTransactions?: number };
      totalTransactions?: number;
    };
    const value = financial?.summary?.totalTransactions || financial?.totalTransactions || 0;
    return value;
  }, [reports.financial]);

  const totalCosts = useMemo((): number => {
    if (!reports.financial) return 0;
    const financial = reports.financial as {
      summary?: { totalCosts?: number };
      totalCosts?: number;
    };
    const value = financial?.summary?.totalCosts || financial?.totalCosts || 0;
    return value;
  }, [reports.financial]);

  const paymentsByMethod = useMemo(() => {
    if (!reports.financial) return null;
    const financial = reports.financial as {
      paymentsByMethod?: {
        methods?: Record<string, { total?: number; count?: number }>;
        total?: number;
        count?: number;
      };
    };
    return financial?.paymentsByMethod || null;
  }, [reports.financial]);

  const paymentsByDrawer = useMemo(() => {
    if (!reports.financial) return null;
    const financial = reports.financial as {
      paymentsByMethod?: {
        drawers?: Record<string, { total?: number; count?: number }>;
        total?: number;
        count?: number;
      };
    };
    const pbm = financial?.paymentsByMethod;
    if (!pbm) return null;
    return { drawers: pbm.drawers, discounts: (pbm as any).discounts, outstanding: (pbm as any).outstanding, total: pbm.total, count: pbm.count };
  }, [reports.financial]);

  const deliveryFees = useMemo(() => {
    if (!reports.financial) return null;
    const financial = reports.financial as {
      deliveryFees?: { total?: number; count?: number };
    };
    return (financial as any)?.deliveryFees || null;
  }, [reports.financial]);

  // تنسيق الأرقام
  const formatNumber = (num: number) => formatDecimal(num, i18n.language);

  const totalRevenue = basicStats.revenue;

  // تصدير احترافي من السيرفر (PDF / Excel) بنفس بيانات الفلتر الحالي.
  const handleExport = useCallback(async (format: 'pdf' | 'xlsx', reportType: ReportExportType = 'all') => {
    if (!canExportReports(user)) { showNotification(t('common.permissionDenied'), 'error'); return; }
    if (exporting) return;
    setExporting(`${reportType}-${format}`);
    try {
      const filter = buildFilter();
      const blob = format === 'pdf'
        ? await api.exportReportToPDF(reportType, filter)
        : await api.exportReportToExcel(reportType, filter);

      const base = REPORT_EXPORT_NAMES[reportType] || 'تقرير';
      const start = filter.startDate ? dayjs(filter.startDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');
      const end = filter.endDate ? dayjs(filter.endDate).format('YYYY-MM-DD') : start;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${base}-${start}-${end}.${format}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showNotification(
        format === 'pdf' ? t('reports.success.exportPDF') : t('reports.success.exportExcel'),
        'success'
      );
    } catch (error: any) {
      console.error('Report export error:', error);
      showNotification(
        error?.message || (format === 'pdf' ? t('reports.errors.exportPDF') : t('reports.errors.exportExcel')),
        'error'
      );
    } finally {
      setExporting(null);
    }
  }, [buildFilter, exporting, showNotification, t, user]);

  const renderFilterControls = () => {
    return (
      <div className="space-y-3">
        {/* شريط التبويب لنوع الفلتر — لغير المصرح: مخصص فقط ومقفل */}
        <div className="flex flex-wrap gap-2">
          {(canEditFilters
            ? [
                { value: 'period', label: t('reports.filterTypes.period') },
                { value: 'custom', label: t('reports.filterTypes.custom') },
                { value: 'daily', label: t('reports.filterTypes.daily') },
                { value: 'monthly', label: t('reports.filterTypes.monthly') },
                { value: 'yearly', label: t('reports.filterTypes.yearly') },
              ]
            : [{ value: 'custom', label: t('reports.filterTypes.custom') }]
          ).map((tab) => (
            <button
              key={tab.value}
              onClick={() => { if (!canEditFilters) return; const span = tab.value === 'daily' ? 1 : tab.value === 'monthly' ? 31 : tab.value === 'yearly' ? 366 : 0; if (span > 0 && !guardDays(span)) return; setFilterType(tab.value as 'period' | 'custom' | 'daily' | 'monthly' | 'yearly'); }}
              disabled={!canEditFilters && tab.value !== 'custom'}
              className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                filterType === tab.value
                  ? 'bg-orange-600 text-white border-orange-600 shadow'
                  : 'bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600 hover:border-orange-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* محتوى الفلاتر */}
        <div className="space-y-4">
          {filterType === 'period' && (
            <div className="flex flex-wrap gap-2">
              {[
                { value: 'today', label: t('reports.periods.today'), span: 1 },
                { value: 'yesterday', label: t('reports.periods.yesterday'), span: 1 },
                { value: 'thisWeek', label: t('reports.periods.thisWeek'), span: 7 },
                { value: 'thisMonth', label: t('reports.periods.thisMonth'), span: 31 },
                { value: 'lastMonth', label: t('reports.periods.lastMonth'), span: 31 },
                { value: 'thisYear', label: t('reports.periods.thisYear'), span: 366 }
              ].map((period) => (
                <button
                  key={period.value}
                  onClick={() => { if (!canEditFilters) return; if (!guardDays(period.span)) return; setSelectedPeriod(period.value); }}
                  disabled={!canEditFilters}
                  className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                    selectedPeriod === period.value
                      ? 'bg-orange-600 text-white border-orange-600 shadow'
                      : 'bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600 hover:border-orange-300'
                  }`}
                >
                  {period.label}
                </button>
              ))}
            </div>
          )}

          {filterType === 'custom' && (
            <div className="grid gap-2 sm:grid-cols-2">
              {/* Start Date/Time */}
              <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-500 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.startTime')}</div>
                  <div className="flex gap-1.5 items-center">
                    <DatePicker
                      value={dateRange[0]}
                      onChange={(date) => handleDateChange(date, 'start')}
                      className="flex-1 min-w-0"
                      format="YYYY/MM/DD"
                      allowClear={false}
                      placeholder={t('reports.placeholders.startDate')}
                      disabled={!canEditFilters}
                    />
                    <LocalizedTimePicker
                      value={timeRange[0]}
                      onChange={(time) => handleTimeChange(time, 'start')}
                      className="w-24"
                      minuteStep={15}
                      placeholder={t('reports.placeholders.startTime')}
                      disabled={!canEditFilters}
                    />
                  </div>
                </div>
              </div>

              {/* End Date/Time */}
              <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.endTime')}</div>
                  <div className="flex gap-1.5 items-center">
                    <DatePicker
                      value={dateRange[1]}
                      onChange={(date) => handleDateChange(date, 'end')}
                      className="flex-1 min-w-0"
                      format="YYYY/MM/DD"
                      allowClear={false}
                      placeholder={t('reports.placeholders.endDate')}
                      disabled={!canEditFilters}
                    />
                    <LocalizedTimePicker
                      value={timeRange[1]}
                      onChange={(time) => handleTimeChange(time, 'end')}
                      className="w-24"
                      minuteStep={15}
                      placeholder={t('reports.placeholders.endTime')}
                      disabled={!canEditFilters}
                    />
                  </div>
                </div>
              </div>

              {/* Selected Range Summary */}
              <div className="col-span-2 p-4 bg-blue-50 dark:bg-gray-700 rounded-lg border border-blue-100 dark:border-gray-600">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col">
                    <span className="text-sm text-blue-600 dark:text-blue-400 mb-1">{t('reports.from')}</span>
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      {replaceAMPM(dateRange[0].locale(i18n.language).format(`dddd، D MMMM YYYY [${t('reports.timeLabels.at')}] hh:mm A`))}
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-sm text-blue-600 dark:text-blue-400 mb-1">{t('reports.to')}</span>
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      {replaceAMPM(dateRange[1].locale(i18n.language).format(`dddd، D MMMM YYYY [${t('reports.timeLabels.at')}] hh:mm A`))}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {filterType === 'daily' && (
            <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.selectDate')}</div>
                <DatePicker
                  value={dayjs(customDay)}
                  onChange={(date) => {
                    if (!canEditFilters) return;
                    if (date) {
                      if (!guardDays(1)) return;
                      setCustomDay(date.format('YYYY-MM-DD'));
                    }
                  }}
                  className="w-full"
                  format="YYYY/MM/DD"
                  allowClear={false}
                  placeholder={t('reports.selectDate')}
                  disabled={!canEditFilters}
                />
              </div>
            </div>
          )}

          {filterType === 'monthly' && (
            <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <span className="w-2.5 h-2.5 rounded-full bg-purple-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.selectMonth')}</div>
                <DatePicker
                  value={dayjs(customMonth + '-01')}
                  onChange={(date) => {
                    if (!canEditFilters) return;
                    if (date) {
                      if (!guardDays(31)) return;
                      setCustomMonth(date.format('YYYY-MM'));
                    }
                  }}
                  picker="month"
                  className="w-full"
                  format="MMMM YYYY"
                  allowClear={false}
                  placeholder={t('reports.selectMonth')}
                  disabled={!canEditFilters}
                />
              </div>
            </div>
          )}

          {filterType === 'yearly' && (
            <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <span className="w-2.5 h-2.5 rounded-full bg-orange-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.selectYear')}</div>
                <DatePicker
                  value={dayjs(customYear + '-01-01')}
                  onChange={(date) => {
                    if (!canEditFilters) return;
                    if (date) {
                      if (!guardDays(366)) return;
                      setCustomYear(date.format('YYYY'));
                    }
                  }}
                  picker="year"
                  className="w-full"
                  format="YYYY"
                  allowClear={false}
                  placeholder={t('reports.selectYear')}
                  disabled={!canEditFilters}
                />
              </div>
            </div>
          )}

          {/* التوقيت من/إلى — يطبق على كل الأنواع عدا المخصص (وقته مدمج) */}
          {filterType !== 'custom' && (
            <div className="flex items-center gap-2 bg-white dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.timeRangeTitle', 'التوقيت من / إلى')}</div>
                <div className="flex gap-1.5 items-center">
                  <LocalizedTimePicker value={timeRange[0]} onChange={(tm) => handleFilterTimeChange(tm, 'start')} className="flex-1 min-w-0" minuteStep={15} placeholder={t('reports.placeholders.startTime')} disabled={!canEditFilters} />
                  <LocalizedTimePicker value={timeRange[1]} onChange={(tm) => handleFilterTimeChange(tm, 'end')} className="flex-1 min-w-0" minuteStep={15} placeholder={t('reports.placeholders.endTime')} disabled={!canEditFilters} />
                </div>
              </div>
            </div>
          )}

          {/* Display selected date range */}
          <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
            <span className="font-medium">{t('reports.dateRange')}:</span> {getDateRangeLabel()}
          </div>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-orange-600 dark:border-orange-400"></div>
      </div>
    );
  }

  return (
    <ConfigProvider
      direction={i18n.language === 'ar' ? 'rtl' : 'ltr'}
      locale={getAntdLocale()}
      theme={{
        token: {
          fontFamily: 'Tajawal, sans-serif',
        },
      }}
    >
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-4 md:p-6 transition-colors duration-300" dir={i18n.language === 'ar' ? 'rtl' : 'ltr'}>
      {/* Header Section */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700 transition-all duration-300">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-3 sm:gap-4">
            <div className="w-12 h-12 sm:w-16 sm:h-16 bg-gradient-to-br from-orange-500 to-orange-600 dark:from-orange-600 dark:to-orange-700 rounded-2xl flex items-center justify-center shadow-lg flex-shrink-0">
              <BarChart3 className="text-white w-6 h-6 sm:w-8 sm:h-8" />
            </div>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white mb-1">{t('reports.title')}</h1>
              <p className="text-gray-600 dark:text-gray-400 text-xs sm:text-sm">{t('reports.subtitle')}</p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto">
            <button
              onClick={loadReports}
              disabled={loading}
              className="w-full md:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 rounded-xl shadow-md hover:shadow-lg transition-all duration-200 font-medium disabled:opacity-50"
            >
              <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('reports.refresh')}</span>
            </button>
            <button
              onClick={() => void handleExport('pdf', 'all')}
              disabled={!!exporting || loading}
              title={t('reports.exportPDFHint', 'تصدير التقرير الشامل كملف PDF')}
              className="w-full md:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-red-50 hover:bg-red-100 dark:bg-red-900/30 dark:hover:bg-red-900/50 text-red-600 dark:text-red-300 border border-red-100 dark:border-red-900/40 rounded-xl shadow-md font-bold transition-colors disabled:opacity-50"
            >
              <FileDown className="w-5 h-5" />
              <span>{exporting === 'all-pdf' ? t('reports.exporting', 'جارٍ التصدير…') : t('reports.exportPDF', 'تصدير PDF')}</span>
            </button>
            <button
              onClick={() => void handleExport('xlsx', 'all')}
              disabled={!!exporting || loading}
              title={t('reports.exportExcelHint', 'تصدير التقرير الشامل كملف Excel')}
              className="w-full md:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-900/40 rounded-xl shadow-md font-bold transition-colors disabled:opacity-50"
            >
              <FileSpreadsheet className="w-5 h-5" />
              <span>{exporting === 'all-xlsx' ? t('reports.exporting', 'جارٍ التصدير…') : t('reports.exportExcel', 'تصدير Excel')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Date/Time Picker and Quick Stats Section */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6 mb-6">
        {/* Date/Time Picker Card */}
        <div className="lg:col-span-2">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg border border-gray-200 dark:border-gray-700 overflow-hidden transition-all duration-300">
            <div className="p-6 bg-gradient-to-r from-orange-500 to-orange-600 dark:from-orange-600 dark:to-orange-700">
              <h3 className="text-xl font-bold text-white flex items-center">
                <div className="w-10 h-10 bg-white/20 backdrop-blur-sm rounded-xl flex items-center justify-center ml-3">
                  <Filter className="text-white text-lg" />
                </div>
                {t('reports.reportRange')}
              </h3>
            </div>
            <div className="p-6 bg-gray-50 dark:bg-gray-900">
              {renderFilterControls()}
            </div>
          </div>
        </div>

        {/* Quick Stats Cards */}
        <div className="space-y-2">
          {/* Total Revenue Card */}
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
            <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
              {t('reports.stats.totalRevenue')}
              <button
                onClick={() => setShowRevenue(!showRevenue)}
                title={showRevenue ? t('reports.hideAmount') : t('reports.showAmount')}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
              >
                {showRevenue ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="text-base sm:text-lg font-extrabold text-green-600 dark:text-green-400">
              {showRevenue ? formatCurrency(basicStats.revenue) : '••••••'}
            </div>
          </div>

          {/* Total Orders Card */}
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
            <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.stats.totalOrders')}</div>
            <div className="text-base sm:text-lg font-extrabold text-blue-600 dark:text-blue-400">
              {formatNumber(basicStats.orders)}
            </div>
          </div>

          {/* Total Sessions Card */}
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
            <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.stats.totalSessions')}</div>
            <div className="text-base sm:text-lg font-extrabold text-purple-600 dark:text-purple-400">
              {formatNumber(basicStats.sessions)}
            </div>
          </div>
        </div>
      </div>

      {/* Detailed Statistics with Comparison */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700">
        <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-6 flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-orange-500" />
          <span>{t('reports.sections.detailedStats')}</span>
        </h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
          <StatCardWithComparison
            icon={DollarSign}
            title={t('reports.stats.totalRevenue')}
            current={basicStats.revenue}
            comparison={reports.sales?.comparison?.revenue || null}
            color="green"
            formatValue={(val) => formatCurrency(val)}
            t={t}
          />
          <StatCardWithComparison
            icon={ShoppingCart}
            title={t('reports.stats.totalOrders')}
            current={basicStats.orders}
            comparison={reports.sales?.comparison?.orders || null}
            color="blue"
            formatValue={formatNumber}
            t={t}
          />
          <StatCardWithComparison
            icon={TrendingUp}
            title={t('reports.stats.avgOrderValue')}
            current={basicStats.avgOrderValue}
            comparison={reports.sales?.comparison?.avgOrderValue || null}
            color="purple"
            formatValue={(val) => formatCurrency(val)}
            t={t}
          />
          <StatCardWithComparison
            icon={Users}
            title={t('reports.stats.totalSessions')}
            current={basicStats.sessions}
            comparison={reports.sessions?.comparison?.sessions || null}
            color="orange"
            formatValue={formatNumber}
            t={t}
          />
        </div>
        {reportDiscounts.totalDiscounts > 0 && (
          <div className="mt-4 p-3 bg-purple-50 dark:bg-purple-900/20 rounded-xl border border-purple-200 dark:border-purple-800">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-purple-600 dark:text-purple-400 font-bold text-sm">💰 الخصومات</span>
            </div>
            <div className="flex flex-wrap gap-4 text-sm">
              <span className="text-purple-700 dark:text-purple-300">الخصومات: <span className="font-bold">-{formatCurrency(reportDiscounts.totalDiscounts)}</span></span>
            </div>
          </div>
        )}
      </div>

      {/* Revenue Breakdown */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700">
        <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-6 flex items-center gap-2">
          <DollarSign className="w-6 h-6 text-green-500" />
          <span>{t('reports.sections.revenueDistribution')}</span>
        </h2>
        <div className="grid grid-cols-3 gap-2">
          <RevenueCard
            icon={Gamepad2}
            title={t('reports.playstation')}
            value={revenueBreakdown.playstation}
            total={totalRevenue}
            color="blue"
            i18n={i18n}
            t={t}
          />
          <RevenueCard
            icon={Monitor}
            title={t('reports.computer')}
            value={revenueBreakdown.computer}
            total={totalRevenue}
            color="green"
            i18n={i18n}
            t={t}
          />
          <RevenueCard
            icon={ShoppingCart}
            title={t('reports.cafe')}
            value={revenueBreakdown.cafe}
            total={totalRevenue}
            color="orange"
            i18n={i18n}
            t={t}
          />
        </div>
      </div>

      {/* Top Products by Section */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <ShoppingCart className="w-6 h-6 text-orange-500" />
            <span>{t('reports.sections.topProductsBySection')}</span>
          </h2>
          <div className="flex gap-2">
            <button onClick={() => handleExport('xlsx', 'sales')} className="text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title={t('reports.exportExcel')}>
              <Download className="h-5 w-5" />
            </button>
            <button onClick={() => handleExport('pdf', 'sales')} className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title={t('reports.exportPDF')}>
              <Printer className="h-5 w-5" />
            </button>
          </div>
        </div>
        <TopProductsBySection 
          data={reports.sales?.topProductsBySection || []} 
          t={t}
          i18n={i18n}
          formatCurrency={formatCurrency}
        />
      </div>

      {/* Gaming Sessions - Separate PlayStation and Computer */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700">
        <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-6 flex items-center gap-2">
          <Gamepad2 className="w-6 h-6 text-blue-500" />
          <span>{t('reports.sections.gamingAnalysis')}</span>
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-gradient-to-br from-blue-50 to-blue-100 dark:from-gray-700 dark:to-gray-600 rounded-xl p-6 border border-blue-200 dark:border-gray-600">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Gamepad2 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                {t('reports.sections.playstationSessions')}
              </h3>
              <div className="flex gap-2">
                <button onClick={() => handleExport('xlsx', 'sessions')} className="text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 p-1" title={t('reports.exportExcel')}>
                  <Download className="h-5 w-5" />
                </button>
                <button onClick={() => handleExport('pdf', 'sessions')} className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 p-1" title={t('reports.exportPDF')}>
                  <Printer className="h-5 w-5" />
                </button>
              </div>
            </div>
            <PlayStationSessionsReport 
              data={reports.sessions?.playstation || null} 
              t={t}
              i18n={i18n}
              formatCurrency={formatCurrency}
            />
          </div>

          <div className="bg-gradient-to-br from-green-50 to-green-100 dark:from-gray-700 dark:to-gray-600 rounded-xl p-6 border border-green-200 dark:border-gray-600">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Monitor className="w-5 h-5 text-green-600 dark:text-green-400" />
                {t('reports.sections.computerSessions')}
              </h3>
              <div className="flex gap-2">
                <button onClick={() => handleExport('xlsx', 'sessions')} className="text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 p-1" title={t('reports.exportExcel')}>
                  <Download className="h-5 w-5" />
                </button>
                <button onClick={() => handleExport('pdf', 'sessions')} className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 p-1" title={t('reports.exportPDF')}>
                  <Printer className="h-5 w-5" />
                </button>
              </div>
            </div>
            <ComputerSessionsReport 
              data={reports.sessions?.computer || null} 
              t={t}
              i18n={i18n}
              formatCurrency={formatCurrency}
            />
          </div>
        </div>
      </div>

      {/* Peak Hours Analysis */}
      <ReportSection 
        title={t('reports.sections.peakHoursAnalysis')} 
        onExportExcel={() => handleExport('xlsx', 'peakHours')} 
        onExportPDF={() => handleExport('pdf', 'peakHours')}
        t={t}
      >
        <PeakHoursChart 
          data={reports.sales?.peakHours || null} 
          t={t}
          i18n={i18n}
          formatCurrency={formatCurrency}
        />
      </ReportSection>

      {/* Staff Performance */}
      <ReportSection 
        title={t('reports.sections.staffPerformance')} 
        onExportExcel={() => handleExport('xlsx', 'staffPerformance')} 
        onExportPDF={() => handleExport('pdf', 'staffPerformance')}
        t={t}
      >
        <StaffPerformanceTable 
          data={reports.sales?.staffPerformance || null} 
          t={t}
          i18n={i18n}
          formatCurrency={formatCurrency}
        />
      </ReportSection>

      {/* Financial Summary */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6 mb-4 sm:mb-6 border border-gray-200 dark:border-gray-700">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <DollarSign className="w-6 h-6 text-green-500" />
            <span>{t('reports.sections.financialSummary')}</span>
          </h2>
          <div className="flex gap-2">
            <button onClick={() => handleExport('xlsx', 'financial')} className="text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title={t('reports.exportExcel')}>
              <Download className="h-5 w-5" />
            </button>
            <button onClick={() => handleExport('pdf', 'financial')} className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title={t('reports.exportPDF')}>
              <Printer className="h-5 w-5" />
            </button>
          </div>
        </div>
        {reports.financial ? (
          <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {/* Net Profit Card */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
              <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
                {t('reports.stats.netProfit')}
                <button
                  onClick={() => setShowProfit(!showProfit)}
                  title={showProfit ? t('reports.hideAmount') : t('reports.showAmount')}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
                >
                  {showProfit ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className={`text-base sm:text-lg font-extrabold ${netProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                {showProfit ? formatCurrency(netProfit) : '••••••'}
              </div>
              {netProfit < 0 && (
                <div className="mt-0.5 flex items-center justify-center gap-1 text-[10px] text-red-600 dark:text-red-400">
                  <TrendingDown className="w-3 h-3" />
                  <span>{t('reports.labels.loss')}</span>
                </div>
              )}
            </div>

            {/* Total Costs Card */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
              <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
                {t('reports.stats.totalCosts')}
                <button
                  onClick={() => setShowCosts(!showCosts)}
                  title={showCosts ? t('reports.hideAmount') : t('reports.showAmount')}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
                >
                  {showCosts ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="text-base sm:text-lg font-extrabold text-red-600 dark:text-red-400">
                {showCosts ? formatCurrency(totalCosts) : '••••••'}
              </div>
            </div>

            {/* Profit Margin Card */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
              <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.stats.profitMargin')}</div>
              <div className={`text-base sm:text-lg font-extrabold ${profitMargin >= 0 ? 'text-purple-600 dark:text-purple-400' : 'text-red-600 dark:text-red-400'}`}>
                {formatNumber(profitMargin)}%
              </div>
            </div>

            {/* Total Transactions Card */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
              <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('reports.stats.totalTransactions')}</div>
              <div className="text-base sm:text-lg font-extrabold text-orange-600 dark:text-orange-400">
                {formatNumber(totalTransactions)}
              </div>
            </div>
          </div>
          <PaymentsByMethodCards data={paymentsByMethod} formatCurrency={formatCurrency} />
          <DrawerBreakdownCards data={paymentsByDrawer} formatCurrency={formatCurrency} />
          <DeliveryFeesCards data={deliveryFees} formatCurrency={formatCurrency} />
          </>
        ) : (
          <p className="text-gray-500 dark:text-gray-400 text-center py-8">{t('reports.noFinancialData')}</p>
        )}
      </div>

      {/* Inventory Summary */}
      <ReportSection title={t('reports.sections.inventorySummary')} onExportExcel={() => handleExport('xlsx', 'inventory')} onExportPDF={() => handleExport('pdf', 'inventory')} t={t}>
        {reports.inventory && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <FinancialStat
              label={t('reports.inventorySummary.totalProducts')}
              value={formatNumber((reports.inventory as { totalItems?: number })?.totalItems || 0)}
              color="green"
            />
            <FinancialStat
              label={t('reports.inventorySummary.totalQuantity')}
              value={formatNumber((reports.inventory as { totalQuantity?: number })?.totalQuantity || 0)}
              color="blue"
            />
            <FinancialStat
              label={t('reports.inventorySummary.totalValue')}
              value={formatCurrency((reports.inventory as { totalValue?: number })?.totalValue || 0)}
              color="purple"
            />
            <FinancialStat
              label={t('reports.inventorySummary.lowStock')}
              value={formatNumber((reports.inventory as { lowStockItems?: number })?.lowStockItems || 0)}
              color="orange"
            />
          </div>
        )}
      </ReportSection>
    </div>
    </ConfigProvider>
  );
};

// Helper Components for cleaner structure

const RevenueCard = ({ icon: Icon, title, value, total, color, i18n, t }: RevenueCardProps) => {
  const { formatCurrencyWithLocale } = useCurrency();
  const { currency } = useOrganization();
  const formatCurrency = useCallback((amount: number) => {
    return formatCurrencyUtil(amount, i18n.language, currency);
  }, [i18n.language, currency]);
  
  const valueColor = color === 'blue'
    ? 'text-blue-600 dark:text-blue-400'
    : color === 'green'
      ? 'text-green-600 dark:text-green-400'
      : 'text-orange-600 dark:text-orange-400';

  return (
  <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-center">
    <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
      <Icon className="h-3.5 w-3.5" />
      {title}
      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
        {formatDecimal((value / total) * 100 || 0, i18n.language)}%
      </span>
    </div>
    <div className={`text-base sm:text-lg font-extrabold ${valueColor}`}>
      {formatCurrency(value)}
    </div>
    <div className="text-[10px] text-gray-400 dark:text-gray-500">
      {t('reports.revenueByType')}: {formatCurrency(total)}
    </div>
  </div>
  );
};

const ReportSection = ({ title, onExportExcel, onExportPDF, children, t }: ReportSectionProps) => (
  <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg border border-gray-200 dark:border-gray-700 p-6 hover:shadow-xl transition-all duration-200">
    <div className="flex items-center justify-between mb-6">
      <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">{title}</h3>
      <div className="flex gap-2">
        <button 
          onClick={onExportExcel} 
          className="text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" 
          title={t('reports.exportExcel')}
        >
          <Download className="h-5 w-5" />
        </button>
        <button 
          onClick={onExportPDF} 
          className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" 
          title={t('reports.exportPDF')}
        >
          <Printer className="h-5 w-5" />
        </button>
      </div>
    </div>
    {children}
  </div>
);

const FinancialStat = ({ label, value, color, showWarning = false }: FinancialStatProps) => (
  <div className={`text-center p-6 bg-gradient-to-br from-${color}-50 to-${color}-100 dark:from-gray-700 dark:to-gray-600 rounded-xl hover:shadow-md transition-all duration-200 border-2 border-${color}-200 dark:border-gray-600`}>
    <div className="flex items-center justify-center gap-2 mb-3">
      {showWarning && (
        <svg 
          className="w-6 h-6 text-red-600 dark:text-red-400 animate-pulse" 
          fill="currentColor" 
          viewBox="0 0 20 20"
        >
          <path 
            fillRule="evenodd" 
            d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" 
            clipRule="evenodd" 
          />
        </svg>
      )}
    </div>
    <div className={`text-3xl font-bold text-${color}-700 dark:text-${color}-400 mb-2`}>{value}</div>
    <div className="text-sm font-medium text-gray-600 dark:text-gray-300">{label}</div>
  </div>
);

export default Reports;
