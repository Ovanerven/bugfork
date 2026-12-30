# Re-apply what a host reboot loses: Docker's FORWARD rules for Virtax machines, and the capsule service.
sudo iptables -C DOCKER-USER -s 10.64.0.0/10 -j ACCEPT 2>/dev/null || sudo iptables -I DOCKER-USER -s 10.64.0.0/10 -j ACCEPT
sudo iptables -C DOCKER-USER -d 10.64.0.0/10 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || sudo iptables -I DOCKER-USER -d 10.64.0.0/10 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
pkill -f "[c]apsule.js serve" 2>/dev/null; sleep 1
cd ~/capsule && set -a && . ~/capsule.env && set +a && setsid nohup node packages/service/bin/capsule.js serve >> ~/capsule-service.log 2>&1 < /dev/null &
sleep 3; export PATH=$HOME/.local/bin:$PATH; vx node list 2>&1 | awk '{print $1,$6,$8}'
