import jwt from 'jsonwebtoken';

const ADMIN_SECRET = process.env.ADMIN_JWT_SECRET || 'fallback-admin-secret-change-in-production';

export const generateAdminToken = (username) => {
  return jwt.sign(
    { username, role: 'admin', type: 'admin' },
    ADMIN_SECRET,
    { expiresIn: '24h' }
  );
};

export const verifyAdminToken = (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const cookieToken = req.cookies.adminToken;
    
    console.log('[AdminAuth] Verify token - Auth header present:', !!authHeader);
    console.log('[AdminAuth] Verify token - Cookie present:', !!cookieToken);
    console.log('[AdminAuth] All cookies:', Object.keys(req.cookies || {}));
    
    const token = authHeader?.replace('Bearer ', '') || cookieToken;
    
    if (!token) {
      console.log('[AdminAuth] No token found in request');
      return res.status(401).json({ error: 'Admin authentication required' });
    }

    const decoded = jwt.verify(token, ADMIN_SECRET);
    console.log('[AdminAuth] Token decoded successfully for:', decoded.username);
    
    if (decoded.type !== 'admin') {
      console.log('[AdminAuth] Token type is not admin:', decoded.type);
      return res.status(403).json({ error: 'Admin access required' });
    }

    req.admin = decoded;
    next();
  } catch (error) {
    console.log('[AdminAuth] Token verification failed:', error.message);
    return res.status(401).json({ error: 'Invalid admin token' });
  }
};

export const validateAdminCredentials = (username, password) => {
  const validUsername = process.env.ADMIN_USERNAME || 'admin';
  const validPassword = process.env.ADMIN_PASSWORD || 'change-me-in-production';
  
  console.log('[AdminAuth] Validating credentials for username:', username);
  console.log('[AdminAuth] Expected username:', validUsername);
  console.log('[AdminAuth] Password lengths - provided:', password.length, 'expected:', validPassword.length);
  
  const isValid = username === validUsername && password === validPassword;
  console.log('[AdminAuth] Credential validation result:', isValid);
  
  return isValid;
}; 