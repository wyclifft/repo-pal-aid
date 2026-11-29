import os

cache_file = '/data/data/app.delicoop101/cache/org.chromium.android_webview/029002b493c940df_0'
try:
    with open(cache_file, 'rb') as f:
        data = f.read()
    print('Length:', len(data))
    print('First 200 bytes:', data[:200])

    # Extract readable strings
    print('--- Readable Strings ---')
    import re
    strings = re.findall(b'[b\'"]?[a-zA-Z0-9_\\-/:\\.\\?=&]{4,}[b\'"]?', data)
    for s in strings[:100]:
        try:
            print(s.decode('utf-8'))
        except:
            pass
except Exception as e:
    print('Error:', e)
