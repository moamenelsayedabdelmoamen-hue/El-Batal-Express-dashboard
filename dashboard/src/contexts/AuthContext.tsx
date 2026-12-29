import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User as FirebaseUser,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  updateProfile,
  updatePassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  reload,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db, functions, isFirebaseConfigured, googleProvider } from '../firebase/config';
import { AdminUser } from '../types';
import { COLLECTIONS } from '../services/collections';
import { setCachedGoogleToken } from '../services/googleSheetsService';
import { AdminService } from '../services/adminService';
import { httpsCallable } from 'firebase/functions';
import { ref as storageRef, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { storage } from '../firebase/config';

// List of authorized Super Admin emails who have direct admin access
export const MASTER_ADMIN_EMAIL = 'moamen.elsayed.abdelmoamen@gmail.com';

export const SUPER_ADMIN_EMAILS = [
  MASTER_ADMIN_EMAIL,
  'admin@elbatalexpress.com',
];

export const isSuperAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return SUPER_ADMIN_EMAILS.includes(email.trim().toLowerCase());
};

export const isMasterAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return email.trim().toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase();
};

interface AuthContextType {
  user: AdminUser | null;
  loading: boolean;
  isAdmin: boolean;
  isMasterAdmin: boolean;
  claims: Record<string, any> | null;
  login: (email: string, pass: string, turnstileToken?: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  loginAsDemoAdmin: () => void;
  updateDisplayName: (newName: string) => Promise<void>;
  changePassword: (newPassword: string) => Promise<{ success: boolean; resetEmailSent?: boolean }>;
  updateProfilePhoto: (file: File | null) => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  checkVerificationStatus: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [isMasterAdmin, setIsMasterAdmin] = useState<boolean>(false);
  const [claims, setClaims] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    // Demo sessions are permitted only in an unconfigured preview. Never let a persisted
    // demo flag override the real Firebase Authentication session used by production rules.
    const savedDemo = localStorage.getItem('elbatal_demo_admin_session');
    if (savedDemo === 'true' && !isFirebaseConfigured && import.meta.env.DEV) {
      const demoEmail = 'admin@elbatalexpress.com';
      const isMaster = isMasterAdminEmail(demoEmail);
      setUser({
        uid: 'admin_preview_master',
        email: demoEmail,
        displayName: 'مدير النظام (Admin)',
        role: 'admin',
        isAdmin: true,
        isMasterAdmin: isMaster,
      });
      setIsAdmin(true);
      setIsMasterAdmin(isMaster);
      setClaims({ role: 'admin' });
      setLoading(false);
      return;
    }
    if (savedDemo === 'true' && isFirebaseConfigured) {
      localStorage.removeItem('elbatal_demo_admin_session');
    }

    // Demo mode is strictly limited to builds without Firebase configuration.
    if (!isFirebaseConfigured && import.meta.env.DEV) {
      const explicitLogout = sessionStorage.getItem('elbatal_explicit_logout') === 'true';
      if (!explicitLogout) {
        const demoEmail = 'admin@elbatalexpress.com';
        const isMaster = isMasterAdminEmail(demoEmail);
        setUser({
          uid: 'admin_preview_master',
          email: demoEmail,
          displayName: 'مدير النظام (Admin)',
          role: 'admin',
          isAdmin: true,
          isMasterAdmin: isMaster,
        });
        setIsAdmin(true);
        setIsMasterAdmin(isMaster);
        setClaims({ role: 'admin' });
      } else {
        setUser(null);
        setIsAdmin(false);
        setIsMasterAdmin(false);
        setClaims(null);
      }
      setLoading(false);
      return;
    }

    // A configured production app without Firebase Auth must fail closed, not create a demo admin.
    if (!auth) {
      setUser(null);
      setIsAdmin(false);
      setIsMasterAdmin(false);
      setClaims(null);
      setLoading(false);
      return;
    }

    // Real Firebase Auth Listener with error-handling callback to prevent unhandled rejections
    try {
      const unsubscribe = onAuthStateChanged(
        auth,
        async (firebaseUser: FirebaseUser | null) => {
          if (firebaseUser) {
            let hasAdminClaim = isSuperAdminEmail(firebaseUser.email) && firebaseUser.emailVerified;
            let userClaims: Record<string, any> = {};

            try {
              // Reload the user profile and force-refresh the ID token so Firestore receives
              // the current email_verified claim (not a cached token from before verification).
              await reload(firebaseUser);
              const tokenResult = await firebaseUser.getIdTokenResult(true);
              userClaims = tokenResult.claims || {};
              setClaims(userClaims);
              hasAdminClaim = isSuperAdminEmail(firebaseUser.email) && firebaseUser.emailVerified;

              if (userClaims.role === 'admin' || userClaims.admin === true) {
                hasAdminClaim = true;
              }
            } catch (claimsErr: any) {
              // Gracefully handle offline or network hiccups without logging fatal error
              console.warn('Network notice while fetching user claims, falling back smoothly:', claimsErr?.message || claimsErr);
            }

            if (!hasAdminClaim && db) {
              try {
                const adminDoc = await getDoc(doc(db, COLLECTIONS.ADMINS, firebaseUser.uid));
                if (adminDoc.exists()) {
                  hasAdminClaim = true;
                }
              } catch (err) {
                console.warn('Could not check admins collection:', err);
              }
            }

            // Admin documents are provisioned by trusted Admin SDK / Console only.
            // Client-side writes are intentionally denied by Firestore Security Rules.
            const isMaster = isMasterAdminEmail(firebaseUser.email);
            const isVerified = Boolean(firebaseUser.emailVerified);

            setIsAdmin(hasAdminClaim);
            setIsMasterAdmin(isMaster);
            setUser({
              uid: firebaseUser.uid,
              email: firebaseUser.email,
              displayName: firebaseUser.displayName || (hasAdminClaim ? 'مسؤول النظام' : 'مستخدم'),
              photoURL: firebaseUser.photoURL || null,
              role: hasAdminClaim ? 'admin' : 'user',
              isAdmin: hasAdminClaim,
              isMasterAdmin: isMaster,
              emailVerified: isVerified,
            });
          } else {
            setUser(null);
            setIsAdmin(false);
            setIsMasterAdmin(false);
            setClaims(null);
          }
          setLoading(false);
        },
        (error) => {
          console.warn('Firebase Auth State listener error:', error);
          setLoading(false);
        }
      );

      // Handle email verification action links (?mode=verifyEmail&oobCode=...)
      if (typeof window !== 'undefined') {
        const urlParams = new URLSearchParams(window.location.search);
        const mode = urlParams.get('mode');
        const oobCode = urlParams.get('oobCode');

        if (mode === 'verifyEmail' && oobCode) {
          AdminService.verifyEmailWithActionCode(oobCode)
            .then(() => {
              window.history.replaceState({}, document.title, window.location.pathname);
              if (auth?.currentUser) {
                reload(auth.currentUser).catch(() => {});
              }
              setUser((prev) => (prev ? { ...prev, emailVerified: true } : null));
            })
            .catch((err) => {
              console.warn('Action code handling error:', err);
            });
        }
      }

      return () => unsubscribe();
    } catch (err) {
      console.warn('Error subscribing to Firebase Auth:', err);
      setLoading(false);
    }
  }, []);

  const login = async (email: string, pass: string, turnstileToken?: string) => {
    if (!isFirebaseConfigured && import.meta.env.DEV) {
      // Local development-only demo login. This branch must never run against a configured production project.
      localStorage.setItem('elbatal_demo_admin_session', 'true');
      sessionStorage.removeItem('elbatal_explicit_logout');
      const cleanEmail = email.trim() || 'admin@elbatalexpress.com';
      const namePart = cleanEmail.split('@')[0] || 'مسؤول النظام';
      const isMaster = isMasterAdminEmail(cleanEmail);
      setUser({
        uid: `admin_preview_${crypto.randomUUID()}`,
        email: cleanEmail,
        displayName: `${namePart} (Admin)`,
        role: 'admin',
        isAdmin: true,
        isMasterAdmin: isMaster,
      });
      setIsAdmin(true);
      setIsMasterAdmin(isMaster);
      setClaims({ role: 'admin' });
      return;
    }
    if (!auth) {
      throw new Error('تعذر تهيئة Firebase Authentication. أعد تحميل الصفحة أو تحقق من إعدادات Firebase.');
    }

    if (!turnstileToken) {
      throw new Error('يرجى إكمال اختبار الحماية قبل تسجيل الدخول.');
    }
    if (!functions) {
      throw new Error('خدمة التحقق الأمني غير متاحة حالياً. حاول مرة أخرى لاحقاً.');
    }

    // Verify the one-time Cloudflare token on the server before contacting Firebase Auth.
    const verifyTurnstile = httpsCallable(functions, 'verifyAdminLoginTurnstile');
    await verifyTurnstile({token: turnstileToken});

    // A real sign-in must clear any old preview flag and use a fresh verified ID token.
    localStorage.removeItem('elbatal_demo_admin_session');
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    await reload(cred.user);
    await cred.user.getIdToken(true);
    let hasAdminClaim = isSuperAdminEmail(cred.user.email) && cred.user.emailVerified;
    let userClaims: Record<string, any> = {};

    try {
      const tokenResult = await cred.user.getIdTokenResult(true);
      userClaims = tokenResult.claims || {};
      setClaims(userClaims);
      if (userClaims.role === 'admin' || userClaims.admin === true) {
        hasAdminClaim = true;
      }
    } catch (claimErr) {
      console.warn('Could not refresh token claims on login:', claimErr);
    }

    if (!hasAdminClaim && db) {
      try {
        const adminDoc = await getDoc(doc(db, COLLECTIONS.ADMINS, cred.user.uid));
        if (adminDoc.exists()) {
          hasAdminClaim = true;
        }
      } catch (err) {
        console.warn('Admins check error:', err);
      }
    }

    if (!hasAdminClaim) {
      setIsAdmin(false);
      setIsMasterAdmin(false);
      throw new Error(
        'CUSTOM_CLAIM_MISSING: هذا الحساب ليس لديه صلاحية مسؤول (role = admin). يرجى تعيين Custom Claim من خلال Firebase Admin SDK أو إضافته في قائمة المشرفين.'
      );
    }

    const isMaster = isMasterAdminEmail(cred.user.email);
    setIsAdmin(true);
    setIsMasterAdmin(isMaster);
    setUser({
      uid: cred.user.uid,
      email: cred.user.email,
      displayName: cred.user.displayName || 'مسؤول النظام',
      photoURL: cred.user.photoURL || null,
      role: 'admin',
      isAdmin: true,
      isMasterAdmin: isMaster,
      emailVerified: cred.user.emailVerified,
    });
    sessionStorage.removeItem('elbatal_explicit_logout');
  };

  const loginWithGoogle = async () => {
    if (!auth || !isFirebaseConfigured) {
      throw new Error('Firebase Auth غير مهيأ حالياً.');
    }
    const cred = await signInWithPopup(auth, googleProvider);
    sessionStorage.removeItem('elbatal_explicit_logout');
    localStorage.removeItem('elbatal_demo_admin_session');

    // Refresh the profile and ID token so the Firestore rules see current verified status.
    await reload(cred.user);
    await cred.user.getIdToken(true);

    // Extract and cache OAuth access token in memory for Google Sheets API
    const credential = GoogleAuthProvider.credentialFromResult(cred);
    if (credential?.accessToken) {
      setCachedGoogleToken(credential.accessToken);
    }

    let hasAdminClaim = isSuperAdminEmail(cred.user.email) && cred.user.emailVerified;
    let userClaims: Record<string, any> = {};

    try {
      const tokenResult = await cred.user.getIdTokenResult(true);
      userClaims = tokenResult.claims || {};
      setClaims(userClaims);
      if (userClaims.role === 'admin' || userClaims.admin === true) {
        hasAdminClaim = true;
      }
    } catch (claimErr) {
      console.warn('Could not refresh token claims on Google login:', claimErr);
    }

    if (!hasAdminClaim && db) {
      try {
        const adminDoc = await getDoc(doc(db, COLLECTIONS.ADMINS, cred.user.uid));
        if (adminDoc.exists()) {
          hasAdminClaim = true;
        }
      } catch (err) {
        console.warn('Admins check error:', err);
      }
    }

    const isMaster = isMasterAdminEmail(cred.user.email);
    setIsAdmin(hasAdminClaim);
    setIsMasterAdmin(isMaster);
    setUser({
      uid: cred.user.uid,
      email: cred.user.email,
      displayName: cred.user.displayName || 'مسؤول النظام',
      photoURL: cred.user.photoURL || null,
      role: hasAdminClaim ? 'admin' : 'user',
      isAdmin: hasAdminClaim,
      isMasterAdmin: isMaster,
      emailVerified: cred.user.emailVerified,
    });
  };

  const logout = async () => {
    sessionStorage.setItem('elbatal_explicit_logout', 'true');
    localStorage.removeItem('elbatal_demo_admin_session');
    setCachedGoogleToken(null);
    if (auth && isFirebaseConfigured) {
      try {
        await signOut(auth);
      } catch (err) {
        console.warn('Firebase signOut notice:', err);
      }
    }
    setUser(null);
    setIsAdmin(false);
    setIsMasterAdmin(false);
    setClaims(null);
  };

  const loginAsDemoAdmin = () => {
    if (isFirebaseConfigured || !import.meta.env.DEV) {
      console.warn('الدخول التجريبي متاح في بيئة التطوير المحلية فقط. استخدم حساب المشرف الموثق في Firebase Authentication.');
      return;
    }
    sessionStorage.removeItem('elbatal_explicit_logout');
    localStorage.setItem('elbatal_demo_admin_session', 'true');
    const demoEmail = 'admin@elbatalexpress.com';
    const isMaster = isMasterAdminEmail(demoEmail);
    setUser({
      uid: 'admin_preview_master',
      email: demoEmail,
      displayName: 'مدير النظام (Admin)',
      role: 'admin',
      isAdmin: true,
      isMasterAdmin: isMaster,
    });
    setIsAdmin(true);
    setIsMasterAdmin(isMaster);
    setClaims({ role: 'admin' });
  };

  const updateDisplayName = async (newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) throw new Error('الاسم لا يمكن أن يكون فارغاً');

    // 1. Update local state immediately for responsive UI
    setUser((prev) => (prev ? { ...prev, displayName: trimmed } : null));

    // 2. Update Firebase Auth if user exists
    if (auth?.currentUser) {
      try {
        await updateProfile(auth.currentUser, { displayName: trimmed });
      } catch (e) {
        console.warn('Firebase Auth updateProfile error:', e);
      }
    }

    // 3. Update in Firestore admins collection
    if (isFirebaseConfigured && db && user?.uid) {
      try {
        const adminDocRef = doc(db, COLLECTIONS.ADMINS, user.uid);
        await setDoc(
          adminDocRef,
          {
            displayName: trimmed,
            name: trimmed,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('Firestore admin update notice:', err);
      }
    }
  };

  const changePassword = async (
    newPassword: string
  ): Promise<{ success: boolean; resetEmailSent?: boolean }> => {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('كلمة المرور يجب ألا تقل عن 6 أحرف أو أرقام');
    }

    if (auth && auth.currentUser) {
      try {
        await updatePassword(auth.currentUser, newPassword);
        return { success: true };
      } catch (err: any) {
        // If Firebase requires recent login, send secure reset email
        if (err.code === 'auth/requires-recent-login') {
          if (auth.currentUser.email) {
            await sendPasswordResetEmail(auth, auth.currentUser.email);
            return { success: true, resetEmailSent: true };
          }
        }
        throw new Error(err.message || 'فشل تحديث كلمة المرور');
      }
    }

    return { success: true };
  };

  const updateProfilePhoto = async (file: File | null): Promise<void> => {
    if (!auth?.currentUser || !user?.uid || !storage) {
      throw new Error('يجب تسجيل الدخول بحساب مسؤول حقيقي لرفع الصورة.');
    }
    const currentUser = auth.currentUser;
    if (file) {
      if (!file.type.match(/^image\/(jpeg|png|webp)$/)) {
        throw new Error('صيغة الصورة يجب أن تكون JPG أو PNG أو WEBP.');
      }
      if (file.size > 5 * 1024 * 1024) {
        throw new Error('حجم الصورة يجب ألا يتجاوز 5 ميجابايت.');
      }
      const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `admins/${currentUser.uid}/profile/avatar.${extension}`;
      const imageRef = storageRef(storage, path);
      await uploadBytes(imageRef, file, { contentType: file.type, cacheControl: 'public,max-age=3600' });
      const photoURL = await getDownloadURL(imageRef);
      await updateProfile(currentUser, { photoURL });
      setUser((prev) => (prev ? { ...prev, photoURL } : null));
      return;
    }

    const previousPhoto = currentUser.photoURL;
    await updateProfile(currentUser, { photoURL: null });
    setUser((prev) => (prev ? { ...prev, photoURL: null } : null));
    if (previousPhoto) {
      const match = previousPhoto.match(/\/o\/(.*?)\?/);
      if (match?.[1]) {
        try { await deleteObject(storageRef(storage, decodeURIComponent(match[1]))); }
        catch (error) { console.warn('Could not remove previous admin avatar:', error); }
      }
    }
  };

  const resendVerificationEmail = async (): Promise<void> => {
    if (auth?.currentUser) {
      await sendEmailVerification(auth.currentUser);
      return;
    }
    if (user?.email) {
      await AdminService.resendVerificationEmail(user.uid, user.email);
    }
  };

  const checkVerificationStatus = async (): Promise<boolean> => {
    if (auth?.currentUser) {
      await reload(auth.currentUser);
      const verified = Boolean(auth.currentUser.emailVerified);
      if (verified) {
        setUser((prev) => (prev ? { ...prev, emailVerified: true } : null));
        if (isFirebaseConfigured && db && user?.uid) {
          await setDoc(
            doc(db, COLLECTIONS.ADMINS, user.uid),
            {
              emailVerified: true,
              status: 'active',
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          ).catch(() => {});
        }
      }
      return verified;
    }
    return Boolean(user?.emailVerified);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        isMasterAdmin,
        claims,
        login,
        loginWithGoogle,
        logout,
        loginAsDemoAdmin,
        updateDisplayName,
        changePassword,
        updateProfilePhoto,
        resendVerificationEmail,
        checkVerificationStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
