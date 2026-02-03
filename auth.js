// auth.js - Authentication helper
async function requireAdmin() {
    try {
        const response = await fetch('/api/me');
        if (!response.ok) {
            window.location.href = 'login.html';
            return false;
        }
        const data = await response.json();
        if (data.role !== 'admin') {
            alert('Hanya admin yang bisa mengakses halaman ini');
            window.location.href = 'dashboard.html';
            return false;
        }
        return true;
    } catch (error) {
        console.error('Auth error:', error);
        window.location.href = 'login.html';
        return false;
    }
}

async function requireKasir() {
    try {
        const response = await fetch('/api/me');
        if (!response.ok) {
            window.location.href = 'login.html';
            return false;
        }
        const data = await response.json();
        if (data.role !== 'kasir') {
            alert('Hanya kasir yang bisa mengakses halaman ini');
            window.location.href = 'dashboard.html';
            return false;
        }
        return true;
    } catch (error) {
        console.error('Auth error:', error);
        window.location.href = 'login.html';
        return false;
    }
}

async function requireLogin() {
    try {
        const response = await fetch('/api/me');
        if (!response.ok) {
            window.location.href = 'login.html';
            return false;
        }
        return true;
    } catch (error) {
        console.error('Auth error:', error);
        window.location.href = 'login.html';
        return false;
    }
}

async function logout() {
    try {
        await fetch('/api/logout', { method: 'POST' });
    } catch (error) {
        console.error('Logout error:', error);
    }
    window.location.href = 'login.html';
}

// Login function for login.html
async function login(username, password) {
    try {
        const response = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        
        if (response.ok) {
            const data = await response.json();
            return { success: true, role: data.role };
        } else {
            const error = await response.json();
            return { success: false, message: error.error || 'Login gagal' };
        }
    } catch (error) {
        console.error('Login error:', error);
        return { success: false, message: 'Terjadi kesalahan koneksi' };
    }
}