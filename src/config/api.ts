/**
 * API Configuration Utility
 * Centralizes the server URL configuration for consistent usage across the application
 */

export const API_CONFIG = {
  /**
   * Get the backend server URL from environment variables
   * Falls back to localhost:3005 for development
   */
  getServerUrl: (): string => {
    return import.meta.env.VITE_SERVER_URL || 'http://localhost:3005';
  },

  /**
   * Get the full API base URL
   */
  getApiUrl: (): string => {
    return `${API_CONFIG.getServerUrl()}/api`;
  },

  /**
   * Create a full API endpoint URL
   */
  getApiEndpoint: (path: string): string => {
    // Remove leading slash if present to avoid double slashes
    const cleanPath = path.startsWith('/') ? path.slice(1) : path;
    return `${API_CONFIG.getApiUrl()}/${cleanPath}`;
  }
};

export default API_CONFIG;
