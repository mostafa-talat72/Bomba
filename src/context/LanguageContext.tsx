import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { languages } from '../i18n/config';
import api from '../services/api';
import { safeGet, safeSet } from '../utils/safeStorage';

interface LanguageContextType {
  currentLanguage: string;
  language: string;
  changeLanguage: (lang: string, saveToDatabase?: boolean) => Promise<void>;
  languages: typeof languages;
  isRTL: boolean;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export const LanguageProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { i18n } = useTranslation();
  const [currentLanguage, setCurrentLanguage] = useState(i18n.language || 'ar');
  const [isRTL, setIsRTL] = useState(true);

  // Listen to i18n language changes
  useEffect(() => {
    const handleLanguageChange = (lng: string) => {
      setCurrentLanguage(lng);
      const language = languages.find(l => l.code === lng);
      if (language) {
        setIsRTL(language.dir === 'rtl');
        
        
        // Apply direction to document
        document.documentElement.dir = language.dir;
        document.documentElement.lang = lng;
        
        // Check if user is authenticated
        const token = safeGet('token');
        // For auth pages or not logged in, keep body as ltr
        const isAuthPage = window.location.pathname.match(/^\/(login|register|verify-email|reset-password|email-actions)/);
        
        // Apply direction to body
        // If authenticated and not on auth page, apply the language direction
        // Otherwise keep ltr for auth pages
        if (token && !isAuthPage) {
          document.body.dir = language.dir;
        } else {
          document.body.dir = 'ltr';
        }
        
        // Store in localStorage
        safeSet('language', lng);
      }
    };

    // Set initial language
    handleLanguageChange(i18n.language);

    // Subscribe to language changes
    i18n.on('languageChanged', handleLanguageChange);

    // Cleanup
    return () => {
      i18n.off('languageChanged', handleLanguageChange);
    };
  }, [i18n]);

  useEffect(() => {
    const language = languages.find(l => l.code === currentLanguage);
    if (language) {
      setIsRTL(language.dir === 'rtl');
    }
  }, [currentLanguage]);

  const changeLanguage = async (lang: string, saveToDatabase: boolean = true) => {
    try {
      const language = languages.find(l => l.code === lang);
      if (language) {
        // Update state immediately before async operations
        setCurrentLanguage(lang);
        setIsRTL(language.dir === 'rtl');
        
        // Apply language and direction to document
        document.documentElement.lang = lang;
        document.documentElement.dir = language.dir;
        
        // Check if user is authenticated
        const token = safeGet('token');
        // For auth pages or not logged in, keep body as ltr
        const isAuthPage = window.location.pathname.match(/^\/(login|register|verify-email|reset-password|email-actions)/);
        
        // Apply direction to body
        // If authenticated and not on auth page, apply the language direction
        // Otherwise keep ltr for auth pages
        if (token && !isAuthPage) {
          document.body.dir = language.dir;
        } else {
          document.body.dir = 'ltr';
        }
        
        // Store in localStorage
        safeSet('language', lang);
        
        // Change i18n language (this triggers re-render)
        await i18n.changeLanguage(lang);
        
        // Save to database if requested (default: true) - do this last
        if (saveToDatabase) {
          try {
            if (token) {
              await api.updateGeneralSettings({ language: lang });
            }
          } catch (dbError) {
            console.warn('Failed to save language to database:', dbError);
            // Don't throw error, language is still applied locally
          }
        }
      }
    } catch (error) {
      console.error('Error changing language:', error);
    }
  };

  return (
    <LanguageContext.Provider
      value={{
        currentLanguage,
        language: currentLanguage,
        changeLanguage,
        languages,
        isRTL,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
};
