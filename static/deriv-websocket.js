// Deriv Data Cache Manager - Persists data across page navigation
class DerivDataCache {
    constructor() {
        this.CACHE_KEY = 'deriv_app_data';
        this.CACHE_EXPIRY = 5 * 60 * 1000; // 5 minutes
    }

    save(data) {
        const cacheData = {
            timestamp: Date.now(),
            data: data
        };
        localStorage.setItem(this.CACHE_KEY, JSON.stringify(cacheData));
    }

    load() {
        try {
            const cached = localStorage.getItem(this.CACHE_KEY);
            if (!cached) return null;

            const cacheData = JSON.parse(cached);
            const age = Date.now() - cacheData.timestamp;

            // Return cached data even if expired (it's better than N/A)
            // But mark it as stale
            return {
                ...cacheData.data,
                _isStale: age > this.CACHE_EXPIRY,
                _age: age
            };
        } catch (error) {
            console.error('Failed to load cache:', error);
            return null;
        }
    }

    clear() {
        localStorage.removeItem(this.CACHE_KEY);
    }

    update(field, value) {
        const cached = this.load();
        const data = cached || {};
        delete data._isStale;
        delete data._age;
        
        data[field] = value;
        this.save(data);
    }
}

// Deriv WebSocket connection manager for real-time balance streaming
class DerivWebSocketClient {
    constructor() {
        this.ws = null;
        this.state = 'disconnected'; // disconnected, connecting, connected, reconnecting, error
        this.subscriptions = new Map();
        this.cache = new DerivDataCache();
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 1000; // Start with 1 second
        this.reconnectTimer = null;
        this.heartbeatTimer = null;
        this.requestId = 1;
        this.pendingRequests = new Map();
        this.messageHandlers = new Map();
    }

    async initialize() {
        // First, load and display cached data immediately
        this.loadCachedData();
        
        // Then connect to get fresh data
        await this.connect();
    }

    loadCachedData() {
        const cached = this.cache.load();
        
        if (!cached) {
            console.log('No cached data available');
            return;
        }

        console.log('Loading cached data (age:', Math.round(cached._age / 1000), 'seconds)');
        
        // IMPORTANT: Don't show cached data if it's more than 10 seconds old
        // This prevents showing stale account selections
        if (cached._age > 10000) {
            console.warn('Cache too old, skipping cached data display');
            return;
        }
        
        // Display cached balance
        if (cached.balance !== undefined) {
            this.updateBalance(cached.balance, true); // true = from cache
        }

        // Display cached account info
        if (cached.account) {
            this.updateAccountInfo(cached.account, true);
        }

        // Show stale indicator if data is old
        if (cached._isStale) {
            console.warn('Cached data is stale, fetching fresh data...');
        }
    }

    async connect() {
        if (this.state === 'connecting' || this.state === 'connected') {
            console.log('Already connecting or connected, skipping duplicate connection attempt');
            return;
        }

        // Cancel any pending reconnect
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }

        this.state = 'connecting';

        try {
            console.log('Starting WebSocket connection flow...');
            
            // 1. Get list of accounts
            console.log('Step 1: Fetching accounts...');
            const accountsRes = await fetch('/accounts', {
                credentials: 'same-origin'
            });
            
            if (!accountsRes.ok) {
                console.error('Failed to fetch accounts:', accountsRes.status, accountsRes.statusText);
                const error = await accountsRes.json().catch(() => ({}));
                console.error('Error details:', error);
                this.handleConnectionError('Failed to fetch accounts');
                return;
            }
            
            const accountsData = await accountsRes.json();
            console.log('Accounts data:', accountsData);
            
            if (!accountsData.accounts || accountsData.accounts.length === 0) {
                console.error('No accounts found for user');
                this.showError('No trading accounts found. Please create an account first.');
                this.state = 'error';
                return;
            }

            // Cache accounts list
            this.cache.update('accounts', accountsData.accounts);

            // 2. Check if user already has a selected account
            console.log('Step 2: Checking for existing selection...');
            let selectedAccount = null;
            
            try {
                const selectedRes = await fetch('/accounts/selected', {
                    credentials: 'same-origin'
                });
                
                if (selectedRes.ok) {
                    const selectedData = await selectedRes.json();
                    console.log('[DEBUG] Server returned selected account:', selectedData);
                    
                    if (selectedData.selected_account && selectedData.selected_account.account_id) {
                        selectedAccount = selectedData.selected_account;
                        console.log('Using existing selected account:', selectedAccount.account_id, selectedAccount.account_type);
                    } else {
                        console.warn('[DEBUG] Server response missing account_id:', selectedData);
                    }
                } else {
                    console.warn('[DEBUG] /accounts/selected returned:', selectedRes.status);
                }
            } catch (error) {
                console.debug('No existing account selection, will auto-select', error);
            }
            
            // 3. If no selection exists, select first active account
            if (!selectedAccount) {
                console.log('Step 3: Auto-selecting first active account...');
                selectedAccount = accountsData.accounts.find(acc => acc.status === 'active');
                
                if (!selectedAccount) {
                    console.error('No active account found');
                    this.showError('No active accounts available');
                    this.state = 'error';
                    return;
                }
                
                console.log('Auto-selected account:', selectedAccount.account_id, selectedAccount.account_type);
                
                // Set the account selection via API
                console.log('Step 4: Setting selected account...');
                const selectRes = await fetch('/accounts/select', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({ account_id: selectedAccount.account_id })
                });
                
                if (!selectRes.ok) {
                    console.error('Failed to select account:', selectRes.status);
                    const error = await selectRes.json().catch(() => ({}));
                    console.error('Error details:', error);
                    this.handleConnectionError('Failed to select account');
                    return;
                }
                
                console.log('Account selected successfully');
            } else {
                console.log('Step 3-4: Using pre-selected account, skipping API call');
            }
            
            // Cache selected account and update UI
            this.cache.update('account', selectedAccount);
            this.updateAccountInfo(selectedAccount, false);

            // 5. Get WebSocket URL with OTP (fresh for each connection)
            console.log('Step 5: Getting fresh WebSocket URL with OTP...');
            const wsRes = await fetch('/websocket/url', {
                credentials: 'same-origin'
            });
            
            if (!wsRes.ok) {
                console.error('Failed to get WebSocket URL:', wsRes.status);
                const error = await wsRes.json().catch(() => ({}));
                console.error('Error details:', error);
                this.handleConnectionError('Failed to get WebSocket URL');
                return;
            }
            
            const wsData = await wsRes.json();
            console.log('WebSocket URL received');

            if (!wsData.websocket_url) {
                console.error('No WebSocket URL in response:', wsData);
                this.state = 'error';
                return;
            }

            // 6. Connect to WebSocket
            console.log('Step 6: Connecting to WebSocket...');
            this.ws = new WebSocket(wsData.websocket_url);

            this.ws.onopen = () => {
                console.log('✓ WebSocket connected successfully');
                this.state = 'connected';
                this.reconnectAttempts = 0;
                this.reconnectDelay = 1000; // Reset backoff
                
                // Start heartbeat to keep connection alive
                this.startHeartbeat();
                
                // Resubscribe to all previous subscriptions
                this.resubscribeAll();
            };

            this.ws.onmessage = (event) => {
                const message = JSON.parse(event.data);
                this.handleMessage(message);
            };

            this.ws.onerror = (error) => {
                console.error('WebSocket error:', error);
                // Don't set state here - let onclose handle state transitions
                // Setting 'error' here would prevent reconnection logic in onclose
            };

            this.ws.onclose = (event) => {
                console.log('WebSocket disconnected:', event.code, event.reason);
                const wasConnectedOrConnecting = this.state === 'connected' || this.state === 'reconnecting' || this.state === 'connecting';
                this.state = 'disconnected';
                this.ws = null;
                
                // Clear heartbeat
                if (this.heartbeatTimer) {
                    clearInterval(this.heartbeatTimer);
                    this.heartbeatTimer = null;
                }
                
                // Reject all pending trading operations (not subscriptions)
                // Trading operations (buy/sell) must never be replayed after reconnection
                if (this.pendingRequests.size > 0) {
                    console.warn(`Rejecting ${this.pendingRequests.size} pending requests due to disconnect`);
                    for (const [reqId, pending] of this.pendingRequests.entries()) {
                        pending.reject(new Error('WebSocket disconnected before response received'));
                    }
                    this.pendingRequests.clear();
                }
                
                // Auto-reconnect if not intentional disconnect and haven't exceeded max attempts
                // Now includes initial connection failures (connecting state)
                if (event.code !== 1000 && wasConnectedOrConnecting && this.reconnectAttempts < this.maxReconnectAttempts) {
                    this.reconnect();
                } else if (this.reconnectAttempts >= this.maxReconnectAttempts) {
                    console.error('Max reconnection attempts reached. Please refresh the page.');
                    this.state = 'error';
                }
            };

        } catch (error) {
            console.error('Connection error:', error);
            this.state = 'error';
            this.handleConnectionError('Connection failed: ' + error.message);
        }
    }

    startHeartbeat() {
        // Clear any existing heartbeat
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
        }
        
        // Send ping every 30 seconds to keep connection alive
        this.heartbeatTimer = setInterval(() => {
            if (this.state === 'connected' && this.ws && this.ws.readyState === WebSocket.OPEN) {
                try {
                    // Send a lightweight ping request
                    this.ws.send(JSON.stringify({ ping: 1 }));
                } catch (error) {
                    console.error('Failed to send heartbeat:', error);
                }
            }
        }, 30000); // 30 seconds
    }

    reconnect() {
        if (this.state === 'connecting' || this.reconnectTimer) {
            return; // Already reconnecting
        }

        this.reconnectAttempts++;
        this.state = 'reconnecting';
        
        // Exponential backoff with jitter
        const jitter = Math.random() * 1000;
        const delay = Math.min(this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1), 30000) + jitter;
        
        console.log(`Reconnecting in ${Math.round(delay/1000)}s... (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
        
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, delay);
    }

    resubscribeAll() {
        console.log('Resubscribing to', this.subscriptions.size, 'subscriptions');
        
        // SAFETY: Only resubscribe to data streams (balance, portfolio, contracts)
        // Trading operations (buy/sell) are NEVER replayed after reconnection
        // They use pendingRequests Map which is cleared on disconnect
        
        // Resubscribe to balance
        if (this.subscriptions.has('balance')) {
            this.subscribeToBalance();
        }
        
        // Resubscribe to portfolio
        if (this.subscriptions.has('portfolio')) {
            this.subscribeToPortfolio();
        }
        
        // Resubscribe to any open contracts
        for (const [key, sub] of this.subscriptions.entries()) {
            if (key.startsWith('contract_')) {
                const contractId = key.replace('contract_', '');
                this.subscribeToContract(contractId);
            }
        }
    }

    subscribeToBalance() {
        if (this.state !== 'connected') {
            console.error('Cannot subscribe: WebSocket not connected');
            return;
        }

        const reqId = this.generateRequestId();
        const request = {
            balance: 1,
            subscribe: 1,
            req_id: reqId
        };

        console.log('Sending balance subscription request:', request);
        this.ws.send(JSON.stringify(request));
        this.subscriptions.set('balance', { req_id: reqId, type: 'balance' });
    }

    subscribeToPortfolio() {
        if (this.state !== 'connected') {
            console.error('Cannot subscribe: WebSocket not connected');
            return;
        }

        const reqId = this.generateRequestId();
        const request = {
            portfolio: 1,
            subscribe: 1,
            req_id: reqId
        };

        console.log('Sending portfolio subscription request');
        this.ws.send(JSON.stringify(request));
        this.subscriptions.set('portfolio', { req_id: reqId, type: 'portfolio' });
    }

    subscribeToContract(contractId) {
        if (this.state !== 'connected') {
            console.error('Cannot subscribe: WebSocket not connected');
            return null;
        }

        const reqId = this.generateRequestId();
        const request = {
            proposal_open_contract: 1,
            contract_id: contractId,
            subscribe: 1,
            req_id: reqId
        };

        console.log('Subscribing to contract:', contractId);
        this.ws.send(JSON.stringify(request));
        
        const subscription = { req_id: reqId, type: 'contract', contract_id: contractId };
        this.subscriptions.set(`contract_${contractId}`, subscription);
        
        return subscription;
    }

    subscribeToProposal(proposalRequest) {
        if (this.state !== 'connected') {
            console.error('Cannot subscribe: WebSocket not connected');
            return Promise.reject(new Error('WebSocket not connected'));
        }

        // Add req_id and subscribe flag to proposal request
        proposalRequest.subscribe = 1;
        
        // Use send() which returns a Promise and handles correlation
        return this.send(proposalRequest);
    }

    forgetProposal(subscriptionId) {
        if (this.state !== 'connected') {
            console.error('Cannot forget: WebSocket not connected');
            return;
        }

        const request = {
            forget: subscriptionId
        };

        console.log('Forgetting proposal subscription:', subscriptionId);
        this.ws.send(JSON.stringify(request));
    }

    buyContract(buyRequest) {
        if (this.state !== 'connected') {
            console.error('Cannot buy: WebSocket not connected');
            return Promise.reject(new Error('WebSocket not connected'));
        }

        // Use send() which returns a Promise and handles correlation
        // This will NOT be replayed on reconnection (safe by design)
        return this.send(buyRequest);
    }

    unsubscribe(subscriptionId) {
        if (this.state !== 'connected' || !subscriptionId) {
            return;
        }

        const request = {
            forget: subscriptionId
        };

        console.log('Unsubscribing from:', subscriptionId);
        this.ws.send(JSON.stringify(request));
    }

    send(message) {
        if (this.state !== 'connected') {
            console.error('Cannot send: WebSocket not connected');
            return Promise.reject(new Error('WebSocket not connected'));
        }

        const reqId = this.generateRequestId();
        message.req_id = reqId;

        return new Promise((resolve, reject) => {
            this.pendingRequests.set(reqId, { resolve, reject, timestamp: Date.now() });
            
            // Timeout after 30 seconds
            setTimeout(() => {
                if (this.pendingRequests.has(reqId)) {
                    this.pendingRequests.delete(reqId);
                    reject(new Error('Request timeout'));
                }
            }, 30000);
            
            this.ws.send(JSON.stringify(message));
        });
    }

    generateRequestId() {
        return this.requestId++;
    }

    on(eventType, handler) {
        if (!this.messageHandlers.has(eventType)) {
            this.messageHandlers.set(eventType, []);
        }
        this.messageHandlers.get(eventType).push(handler);
    }

    off(eventType, handler) {
        if (!this.messageHandlers.has(eventType)) {
            return;
        }
        const handlers = this.messageHandlers.get(eventType);
        const index = handlers.indexOf(handler);
        if (index !== -1) {
            handlers.splice(index, 1);
        }
    }

    handleMessage(message) {
        // Handle request correlation
        if (message.req_id && this.pendingRequests.has(message.req_id)) {
            const pending = this.pendingRequests.get(message.req_id);
            this.pendingRequests.delete(message.req_id);
            
            if (message.error) {
                pending.reject(new Error(message.error.message));
            } else {
                pending.resolve(message);
            }
        }

        // Handle subscription confirmation
        // When a subscription is confirmed, Deriv returns both req_id and subscription.id
        // We need to store the subscription_id for future forget operations
        if (message.subscription && message.req_id) {
            // Find subscription by req_id (from initial request)
            for (const [key, sub] of this.subscriptions.entries()) {
                if (sub.req_id === message.req_id) {
                    sub.subscription_id = message.subscription.id;
                    console.log('✓ Subscription confirmed:', key, 'req_id:', message.req_id, 'subscription_id:', message.subscription.id);
                    break;
                }
            }
        }

        // Handle balance updates
        if (message.balance !== undefined) {
            console.log('Balance update received:', message.balance);
            this.cache.update('balance', message.balance);
            this.updateBalance(message.balance, false);
            
            // Notify handlers
            this.notifyHandlers('balance', message);
        }

        // Handle portfolio updates
        if (message.portfolio) {
            console.log('Portfolio update received');
            this.notifyHandlers('portfolio', message);
        }

        // Handle contract updates
        if (message.proposal_open_contract) {
            console.log('Contract update received');
            this.notifyHandlers('contract_update', message);
        }

        // Handle proposal updates
        if (message.proposal) {
            console.log('Proposal update received');
            this.notifyHandlers('proposal', message);
        }

        // Handle buy responses
        if (message.buy) {
            console.log('Buy response received');
            this.notifyHandlers('buy', message);
        }

        // Handle sell responses
        if (message.sell) {
            console.log('Sell response received');
            this.notifyHandlers('sell', message);
        }

        // Handle ping/pong for heartbeat
        if (message.ping) {
            // Server echoes ping back as pong confirmation
            console.debug('Heartbeat pong received');
        }

        // Handle errors
        if (message.error) {
            console.error('API error:', message.error);
            this.notifyHandlers('error', message);
            
            // Handle specific errors
            if (message.error.code === 'AuthorizationRequired') {
                console.error('Authorization required - OTP may have expired');
                // Trigger reconnection to get fresh OTP
                if (this.ws) {
                    this.ws.close(4001, 'Authorization expired');
                }
            }
        }
    }

    findSubscriptionKey(subscriptionId) {
        for (const [key, sub] of this.subscriptions.entries()) {
            if (sub.subscription_id === subscriptionId) {
                return key;
            }
        }
        return null;
    }

    notifyHandlers(eventType, message) {
        if (this.messageHandlers.has(eventType)) {
            this.messageHandlers.get(eventType).forEach(handler => {
                try {
                    handler(message);
                } catch (error) {
                    console.error('Handler error:', error);
                }
            });
        }
    }

        updateBalance(balanceData, isFromCache = false) {
        console.log(`Updating UI with balance (${isFromCache ? 'cached' : 'live'}):`, balanceData);
        
        // Update balance amount
        const balanceElement = document.getElementById('total-balance');
        if (balanceElement && typeof balanceData.balance === 'number') {
            balanceElement.textContent = balanceData.balance.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
            
            // Add visual indicator for cached data
            if (isFromCache) {
                balanceElement.style.opacity = '0.7';
            } else {
                balanceElement.style.opacity = '1';
            }
        }

        // Update currency
        const currencyElement = document.getElementById('balance-currency');
        if (currencyElement && balanceData.currency) {
            currencyElement.textContent = balanceData.currency;
        }
        
        // Save to backend (Supabase) if this is live data
        if (!isFromCache && typeof balanceData.balance === 'number') {
            this.saveBalanceToBackend(balanceData);
        }
    }
    
    async saveBalanceToBackend(balanceData) {
        try {
            const response = await fetch('/api/save-balance', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                credentials: 'same-origin',
                body: JSON.stringify({
                    balance: balanceData.balance,
                    currency: balanceData.currency,
                    loginid: balanceData.loginid
                })
            });
            
            if (response.ok) {
                console.log('✓ Balance saved to database');
            } else {
                console.warn('Failed to save balance to database:', response.status);
            }
        } catch (error) {
            console.warn('Could not save balance to backend:', error);
            // Don't show error to user - this is a background save
        }
    }

    updateAccountInfo(account, isFromCache = false) {
        console.log(`Updating account info (${isFromCache ? 'cached' : 'live'}):`, account);
        
        const accountTypeElement = document.getElementById('account-type');
        if (accountTypeElement) {
            const accountType = account.account_type || 'Demo';
            const currency = account.currency || 'USD';
            accountTypeElement.textContent = `${accountType} · ${currency}`;
            
            // Add visual indicator for cached data
            if (isFromCache) {
                accountTypeElement.style.opacity = '0.7';
            } else {
                accountTypeElement.style.opacity = '1';
            }
        }

        // Update balance if available in account object
        if (account.balance !== undefined) {
            this.updateBalance({
                balance: account.balance,
                currency: account.currency
            }, isFromCache);
        }
    }

    handleConnectionError(message) {
        console.error('Connection error:', message);
        
        // Still show cached data even if connection fails
        const cached = this.cache.load();
        if (cached) {
            console.log('Showing cached data despite connection error');
        } else {
            this.showError(message);
        }
    }

    showError(message) {
        console.error('Showing error to user:', message);
        
        // Don't overwrite cached data with error message
        const cached = this.cache.load();
        if (cached && cached.balance) {
            console.log('Keeping cached balance visible despite error');
            return;
        }
        
        // Only show error if no cached data
        const balanceElement = document.getElementById('total-balance');
        if (balanceElement) {
            balanceElement.textContent = 'N/A';
        }
    }

    disconnect() {
        if (this.ws) {
            console.log('Disconnecting WebSocket...');
            
            // Clear timers
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.heartbeatTimer) {
                clearInterval(this.heartbeatTimer);
                this.heartbeatTimer = null;
            }
            
            // Reject all pending requests before closing
            if (this.pendingRequests.size > 0) {
                console.warn(`Rejecting ${this.pendingRequests.size} pending requests due to intentional disconnect`);
                for (const [reqId, pending] of this.pendingRequests.entries()) {
                    pending.reject(new Error('WebSocket disconnected intentionally'));
                }
                this.pendingRequests.clear();
            }
            
            // Close WebSocket
            this.ws.close(1000, 'User navigated away'); // 1000 = normal closure
            this.ws = null;
            this.state = 'disconnected';
        }
    }

    async reconnectFresh() {
        console.log('Reconnecting WebSocket for account switch...');
        
        // Disconnect existing connection
        this.disconnect();
        
        // Clear cache to force fresh data
        this.cache.clear();
        
        // Reset reconnect attempts
        this.reconnectAttempts = 0;
        this.reconnectDelay = 1000;
        
        // Reconnect
        await this.connect();
    }

    getState() {
        return this.state;
    }

    isConnected() {
        return this.state === 'connected';
    }
}

// Global instance - exposed on window for access by other modules
window.derivClient = null;

// Initialize on page load
document.addEventListener('DOMContentLoaded', async () => {
    console.log('=== HTS Trade WebSocket Client Starting ===');
    
    // Only initialize if user is authenticated
    try {
        const authCheck = await fetch('/accounts/selected');
        if (authCheck.status === 401) {
            console.debug('User not authenticated - WebSocket will not initialize');
            return;
        }
    } catch (error) {
        console.debug('Auth check failed - WebSocket will not initialize');
        return;
    }
    
    window.derivClient = new DerivWebSocketClient();
    window.derivClient.initialize(); // Load cache first, then connect
});

// Clean up on page unload (but keep cache)
window.addEventListener('beforeunload', () => {
    if (window.derivClient) {
        window.derivClient.disconnect();
    }
});


